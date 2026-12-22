import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { Register } from './pages/Register';

const isSignUp = location.pathname.replace(/\/+$/, '') === '/register';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isSignUp ? <Register /> : <App />}
  </StrictMode>,
);
