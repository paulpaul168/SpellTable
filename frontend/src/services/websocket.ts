import { Scene } from '@/types/map';
import { getApiUrl } from "@/utils/api";
import { authService } from '@/services/auth';

/**
 * Build a valid WebSocket URL from NEXT_PUBLIC_API_URL / getApiUrl().
 * Absolute API bases (e.g. http://localhost:8010) must use that host — not
 * `${window.location.host}${fullUrl}` — or the URL is invalid and WebSocket throws.
 *
 * The backend requires a valid JWT on the handshake, passed as ?token=.
 */
function resolveWebSocketUrl(): string {
    const apiBase = getApiUrl().trim();
    const isAbsolute = /^https?:\/\//i.test(apiBase);

    let baseUrl: string;
    if (isAbsolute) {
        let parsed: URL;
        try {
            parsed = new URL(apiBase);
        } catch {
            throw new SyntaxError(`Invalid NEXT_PUBLIC_API_URL / API base: ${apiBase}`);
        }
        const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
        // FastAPI mounts the socket at /ws on the API origin (no /api prefix).
        baseUrl = `${wsProtocol}//${parsed.host}/ws`;
    } else if (typeof window === 'undefined') {
        baseUrl = `ws://localhost/api/ws`;
    } else {
        const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const path = apiBase.replace(/\/$/, '') || '';
        baseUrl = `${wsProtocol}//${window.location.host}${path}/ws`;
    }

    const token = authService.getToken();
    if (!token) {
        throw new Error('Not authenticated: cannot open WebSocket without a token');
    }
    return `${baseUrl}?token=${encodeURIComponent(token)}`;
}

export interface WebSocketMessage {
    type: string;
    scene?: Scene;
    status?: string;
    clientId?: string;
    fromClientId?: string;
    targetClientId?: string;
    sdp?: RTCSessionDescriptionInit;
    candidate?: RTCIceCandidateInit | null;
    [key: string]: unknown;
}

class WebSocketService {
    private ws: WebSocket | null = null;
    /** Last URL passed to `new WebSocket()` (for diagnostics; `onerror` only receives an empty Event). */
    private lastWsUrl: string | null = null;
    /** Server-assigned id for this socket (used for WebRTC signaling). */
    private clientId: string | null = null;
    private listeners: ((data: WebSocketMessage) => void)[] = [];
    private reconnectAttempts = 0;
    private maxReconnectAttempts = 5;
    private reconnectTimeout: NodeJS.Timeout | null = null;
    private isConnecting = false;
    private messageQueue: string[] = [];
    private connectionCheckInterval: NodeJS.Timeout | null = null;
    private pendingSceneUpdate: Scene | null = null;
    private sceneUpdateTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly sceneUpdateDebounceMs = 300;
    /** Suppress onerror noise when we close a socket still in CONNECTING (Strict Mode / HMR). */
    private closingIntentionally = false;

    connect() {
        if (this.isConnecting || (this.ws && this.ws.readyState === WebSocket.OPEN)) {
            return;
        }

        this.isConnecting = true;

        let wsUrl: string;
        try {
            wsUrl = resolveWebSocketUrl();
        } catch (e) {
            console.error('Failed to create WebSocket connection:', e);
            this.isConnecting = false;
            this.notifyListeners({ type: 'connection_status', status: 'error' });
            this.handleReconnect();
            return;
        }

        console.log('Attempting WebSocket connection to:', wsUrl);
        this.lastWsUrl = wsUrl;

        try {
            this.ws = new WebSocket(wsUrl);
            this.setupWebSocketEventHandlers();
        } catch (error) {
            console.error('Failed to create WebSocket connection:', error);
            this.isConnecting = false;
            this.notifyListeners({ type: 'connection_status', status: 'error' });
            this.handleReconnect();
        }
    }

    private setupWebSocketEventHandlers() {
        if (!this.ws) return;

        this.ws.onopen = () => {
            console.log('✅ WebSocket connected successfully');
            this.reconnectAttempts = 0;
            this.isConnecting = false;
            // clientId arrives with the server's connection_status message

            // Start connection health check
            this.startConnectionHealthCheck();

            // Send any queued messages
            while (this.messageQueue.length > 0) {
                const message = this.messageQueue.shift();
                if (message && this.ws?.readyState === WebSocket.OPEN) {
                    this.ws.send(message);
                }
            }
        };

        this.ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data) as WebSocketMessage;
                if (
                    data.type === 'connection_status' &&
                    data.status === 'connected' &&
                    typeof data.clientId === 'string'
                ) {
                    this.clientId = data.clientId;
                }
                this.notifyListeners(data);
            } catch (error) {
                console.error('Error parsing WebSocket message:', error);
            }
        };

        this.ws.onclose = (event) => {
            const intentional = this.closingIntentionally;
            this.closingIntentionally = false;
            this.isConnecting = false;
            this.clientId = null;
            this.stopConnectionHealthCheck();

            if (!intentional) {
                console.log('🔌 WebSocket disconnected:', event.code, event.reason || '(no reason)');
                this.notifyListeners({ type: 'connection_status', status: 'disconnected' });
            }

            // Only attempt reconnect if it wasn't a manual close
            if (event.code !== 1000) {
                this.handleReconnect();
            }
        };

        this.ws.onerror = () => {
            if (this.closingIntentionally) {
                return;
            }
            // The browser passes a generic Event with no message; details appear on `onclose`.
            console.error('❌ WebSocket error (no details from browser)', {
                url: this.lastWsUrl,
                readyState: this.ws?.readyState,
            });
            this.isConnecting = false;
            this.stopConnectionHealthCheck();
            this.notifyListeners({ type: 'connection_status', status: 'error' });
        };
    }

    private startConnectionHealthCheck() {
        if (this.connectionCheckInterval) {
            clearInterval(this.connectionCheckInterval);
        }

        this.connectionCheckInterval = setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                // Send a ping to keep the connection alive
                try {
                    this.ws.send(JSON.stringify({ type: 'ping' }));
                } catch (error) {
                    console.warn('Failed to send ping, connection may be broken');
                    this.ws.close();
                }
            }
        }, 30000); // Check every 30 seconds
    }

    private stopConnectionHealthCheck() {
        if (this.connectionCheckInterval) {
            clearInterval(this.connectionCheckInterval);
            this.connectionCheckInterval = null;
        }
    }

    private handleReconnect() {
        if (this.reconnectAttempts < this.maxReconnectAttempts) {
            this.reconnectAttempts++;
            const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000);

            if (this.reconnectTimeout) {
                clearTimeout(this.reconnectTimeout);
            }

            this.reconnectTimeout = setTimeout(() => {
                console.log(`🔄 Attempting to reconnect (${this.reconnectAttempts}/${this.maxReconnectAttempts})...`);
                this.connect();
            }, delay);
        } else {
            console.log('⚠️ Max reconnection attempts reached');
            this.notifyListeners({ type: 'connection_status', status: 'failed' });
        }
    }

    send(data: WebSocketMessage) {
        const message = JSON.stringify(data);

        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            try {
                this.ws.send(message);
            } catch (error) {
                console.error('Failed to send WebSocket message:', error);
                // Queue the message for retry
                this.messageQueue.push(message);
                this.reconnect();
            }
        } else {
            // Queue the message if the connection is not ready
            this.messageQueue.push(message);
            // Try to reconnect if not already connecting
            if (!this.isConnecting) {
                this.connect();
            }
        }
    }

    /** Scene sync; debounce with `{ debounce: true }` for high-frequency edits (e.g. AoE resize). */
    sendSceneUpdate(scene: Scene, options?: { debounce?: boolean }) {
        if (!options?.debounce) {
            if (this.sceneUpdateTimer) {
                clearTimeout(this.sceneUpdateTimer);
                this.sceneUpdateTimer = null;
            }
            this.pendingSceneUpdate = null;
            this.send({ type: 'scene_update', scene });
            return;
        }
        this.pendingSceneUpdate = scene;
        if (this.sceneUpdateTimer) {
            clearTimeout(this.sceneUpdateTimer);
        }
        this.sceneUpdateTimer = setTimeout(
            () => this.flushSceneUpdate(),
            this.sceneUpdateDebounceMs,
        );
    }

    flushSceneUpdate() {
        if (this.sceneUpdateTimer) {
            clearTimeout(this.sceneUpdateTimer);
            this.sceneUpdateTimer = null;
        }
        if (!this.pendingSceneUpdate) {
            return;
        }
        const scene = this.pendingSceneUpdate;
        this.pendingSceneUpdate = null;
        this.send({ type: 'scene_update', scene });
    }

    /** Constrained turn advance for the player table hub (server mutates scene). */
    sendTableAction(action: 'next_turn' | 'prev_turn') {
        this.send({ type: 'table_action', action });
    }

    reconnect() {
        if (this.ws) {
            this.closingIntentionally = true;
            this.ws.close();
            this.ws = null;
        }
        this.connect();
    }

    addListener(listener: (data: WebSocketMessage) => void) {
        this.listeners.push(listener);
        return () => {
            this.listeners = this.listeners.filter(l => l !== listener);
        };
    }

    private notifyListeners(data: WebSocketMessage) {
        this.listeners.forEach(listener => {
            try {
                listener(data);
            } catch (error) {
                console.error('Error in WebSocket listener:', error);
            }
        });
    }

    disconnect() {
        if (this.sceneUpdateTimer) {
            clearTimeout(this.sceneUpdateTimer);
            this.sceneUpdateTimer = null;
        }
        this.pendingSceneUpdate = null;
        if (this.ws) {
            this.closingIntentionally = true;
            this.ws.close(1000, 'Manual disconnect');
            this.ws = null;
        }
        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }
        this.stopConnectionHealthCheck();
        this.isConnecting = false;
        this.reconnectAttempts = 0;
        this.messageQueue = [];
    }

    getConnectionStatus(): 'connecting' | 'connected' | 'disconnected' | 'error' | 'failed' {
        if (this.isConnecting) return 'connecting';
        if (this.ws && this.ws.readyState === WebSocket.OPEN) return 'connected';
        if (this.reconnectAttempts >= this.maxReconnectAttempts) return 'failed';
        return 'disconnected';
    }

    getClientId(): string | null {
        return this.clientId;
    }
}

export const websocketService = new WebSocketService();