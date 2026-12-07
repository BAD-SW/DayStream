import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ContextProvider } from './context/ContextManager';
import { BusinessSettingsProvider } from './context/BusinessSettingsContext';
import { ModulesProvider } from './context/ModulesContext';
import { ThemeProvider } from './design-system/themes/ThemeProvider';
import { App } from './App';
import { LanguageSync } from './components/LanguageSync';
import { FormatsSync } from './components/FormatsSync';
import { DialogHost } from './design-system/components/feedback/DialogHost';
import { applyCachedBaseTheme } from './context/ThemeManager';
import './i18n';
import './design-system/tokens/index.css';
import './design-system/themes/dark.css';
import './design-system/themes/light.css';
import './design-system/themes/bold-business.css';
import './design-system/themes/navy.css';
import './design-system/themes/theme-lock.css';
import './design-system/themes/transitions.css';

applyCachedBaseTheme();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ContextProvider>
          <LanguageSync />
          <FormatsSync />
          <BusinessSettingsProvider>
            <ModulesProvider>
            <ThemeProvider>
              <App />
              <DialogHost />
            </ThemeProvider>
            </ModulesProvider>
          </BusinessSettingsProvider>
        </ContextProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
