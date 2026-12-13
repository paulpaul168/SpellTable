/** @type {import('next').NextConfig} */
const nextConfig = {
    reactStrictMode: true,
    output: 'standalone',
    allowedDevOrigins: ['192.168.1.116'],

    // The README screenshot suite starts its own dev server with this env var
    // set so captures are free of the floating dev-tools indicator. Normal
    // dev sessions (env var unset) keep the default indicator.
    ...(process.env.SPELLTABLE_HIDE_DEV_INDICATORS === '1' && {
        devIndicators: false,
    }),

    // Isolated build directory for the capture server so it can run alongside
    // a normal dev server without webpack-cache conflicts.
    ...(process.env.SPELLTABLE_CAPTURE === '1' && {
        distDir: '.next-capture',
    }),

    // Add security headers
    async headers() {
        return [
            {
                source: '/(.*)',
                headers: [
                    {
                        key: 'X-Frame-Options',
                        value: 'DENY'
                    },
                    {
                        key: 'X-Content-Type-Options',
                        value: 'nosniff'
                    },
                    {
                        key: 'Referrer-Policy',
                        value: 'strict-origin-when-cross-origin'
                    },
                    {
                        key: 'Permissions-Policy',
                        value: 'camera=(), microphone=(), geolocation=(), display-capture=(self)'
                    }
                ]
            }
        ];
    },
}

export default nextConfig 