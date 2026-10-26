import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { injectTheme } from '@aws-blocks/blocks/theme';
import '@fontsource/anton/400.css';
import '@fontsource-variable/figtree';
import '@fontsource/jetbrains-mono/400.css';
import './styles.css';
import { App } from './App';

// The Blocks theme provides the Authenticator's base classes; styles.css maps its tokens to ours.
injectTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
