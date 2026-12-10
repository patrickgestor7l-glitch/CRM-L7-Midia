import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './estilos.css';
import { App } from './App.tsx';
import { registrarServiceWorker } from './lib/notificacoes.ts';
import { aplicarTema } from './componentes/aparencia.tsx';

// Antes do primeiro desenho, para não piscar claro no modo escuro.
aplicarTema();

registrarServiceWorker();

createRoot(document.getElementById('raiz')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
