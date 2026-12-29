import '@fontsource/roboto/latin-400.css';
import '@fontsource/roboto/latin-500.css';
import '@fontsource/roboto/latin-700.css';
import 'material-icons/iconfont/filled.css';
import 'material-icons/iconfont/outlined.css';
import '@applemusic-like-lyrics/core/style.css';
import '@applemusic-like-lyrics/react-full/style.css';
import './styles/amllPlayer.css';

import { createStore, Provider } from 'jotai';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initI18n } from '../i18n/index.js';
import PlayerApp from './PlayerApp.jsx';

initI18n();

const store = createStore();
const rootEl = document.getElementById('player-root');

if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <Provider store={store}>
        <PlayerApp />
      </Provider>
    </StrictMode>,
  );
}
