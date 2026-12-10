import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './estilos.css';
import { App } from './App.tsx';
import { registrarServiceWorker } from './lib/notificacoes.ts';

registrarServiceWorker();

createRoot(document.getElementById('raiz')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
