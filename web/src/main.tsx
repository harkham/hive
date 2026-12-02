import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyPalette, storedPalette } from './lib';
import { startPwa } from './push';
import '@fontsource-variable/archivo/wdth.css';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';

// Le thème choisi s'applique dès le départ, écran de connexion compris (pas seulement une fois connecté).
try {
  const theme = localStorage.getItem('hive-theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // stockage indisponible : le thème du système
}
applyPalette(storedPalette());

// L'app installable et ses notifications (service worker).
startPwa();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
