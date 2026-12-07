import { defineCapacitorConfig } from '@quasar/app-vite/capacitor';

export default defineCapacitorConfig({
  appId: 'com.cashonize.wallet',
  appName: 'Cashonize',
  webDir: 'www',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    SystemBars: {
      // the app's CSS reads the --safe-area-inset-* variables, which only this mode injects
      insetsHandling: 'css',
      // index.html sets viewport-fit=cover in Capacitor builds; without this hint the WebView is
      // first laid out below the status bar and jumps under it once the page has loaded
      initialViewportFitValueHint: 'cover',
    },
  },
});
