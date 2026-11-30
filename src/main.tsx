import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { CloudSync } from './components/cloud/CloudSync';
import { AppStateProvider } from './state/AppStateProvider';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppStateProvider>
      <CloudSync>
        <App />
      </CloudSync>
    </AppStateProvider>
  </StrictMode>,
);
