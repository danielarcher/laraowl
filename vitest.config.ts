import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            '@': path.resolve(__dirname, 'resources/js'),
        },
    },
    test: {
        environment: 'jsdom',
        // Node 26 ships its own localStorage, which shadows jsdom's and throws
        // without --localstorage-file. Turn it off so the tests get jsdom's.
        execArgv: ['--no-experimental-webstorage'],
        include: ['resources/js/**/*.test.{ts,tsx}'],
        setupFiles: ['resources/js/test/setup.ts'],
        restoreMocks: true,
        clearMocks: true,
    },
});
