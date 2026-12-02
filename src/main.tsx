import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { CloudSync } from './components/cloud/CloudSync';
import { AppStateProvider } from './state/AppStateProvider';
import { loadDemoConfig } from './lib/demo';

function render() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppStateProvider>
        <CloudSync>
          <App />
        </CloudSync>
      </AppStateProvider>
    </StrictMode>,
  );
}

// Ask the deployment whether sample credentials are accepted before any sign-in screen
// renders. In development this resolves immediately (demo mode is the default).
void loadDemoConfig().catch(() => {}).finally(render);
