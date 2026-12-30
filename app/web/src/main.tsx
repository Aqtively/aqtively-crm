import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { BrandingProvider } from './branding';
import { I18nProvider } from './i18nContext';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrandingProvider>
      <I18nProvider>
        <App />
      </I18nProvider>
    </BrandingProvider>
  </React.StrictMode>,
);
