'use client';

import React, { createContext, useContext, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { authService, User } from '../services/auth';

interface AuthContextType {
    user: User | null;
    isAuthenticated: boolean;
    isAdmin: boolean;
    login: (username: string, password: string) => Promise<void>;
    logout: () => void;
    loading: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [loading, setLoading] = useState(true);
    const router = useRouter();

    useEffect(() => {
        // Validate stored JWT against the server; localStorage alone is not enough
        // (e.g. after SECRET_KEY rotation tokens become invalid).
        const checkAuth = async () => {
            try {
                if (authService.getToken()) {
                    const userInfo = await authService.getCurrentUserInfo();
                    setUser(userInfo);
                }
            } catch (error) {
                console.error('Auth check failed:', error);
                authService.logout();
                setUser(null);
            } finally {
                setLoading(false);
            }
        };

        checkAuth();
    }, []);

    const login = useCallback(async (username: string, password: string) => {
        const user = await authService.login({ username, password });
        setUser(user);

        // Redirect based on user role
        if (user.role === 'admin') {
            router.push('/');
        } else {
            router.push('/viewer');
        }
    }, [router]);

    const logout = useCallback(() => {
        authService.logout();
        setUser(null);
        router.push('/login');
    }, [router]);

    const value = useMemo<AuthContextType>(
        () => ({
            user,
            isAuthenticated: !!user,
            isAdmin: user?.role === 'admin',
            login,
            logout,
            loading,
        }),
        [user, login, logout, loading]
    );

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
}
