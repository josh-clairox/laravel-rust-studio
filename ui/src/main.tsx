import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './styles.css';
import { apiUrl } from './api';
import { App } from './App';
import { LiveProvider } from './live';
import { ToastProvider } from './ui';

const theme = localStorage.getItem('studio:theme');
if (theme === 'light' || theme === 'dark') {
    document.documentElement.dataset.theme = theme;
}

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <LiveProvider url={apiUrl('/stream')}>
            <ToastProvider>
                <App />
            </ToastProvider>
        </LiveProvider>
    </StrictMode>,
);
