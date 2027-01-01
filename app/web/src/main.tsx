import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { BrandingProvider } from './branding';
import { I18nProvider } from './i18nContext';
import './styles.css';
import './design.css';
import './studio.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrandingProvider>
      <I18nProvider>
        <App />
      </I18nProvider>
    </BrandingProvider>
  </React.StrictMode>,
);

// PWA: the service worker caches the app shell so the home-screen app opens fast and offline.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
