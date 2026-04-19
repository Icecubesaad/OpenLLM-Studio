import { createRoot } from 'react-dom/client';
import { App } from './App';

// Find the root element
const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Root element not found. The WebView HTML must contain a <div id="root"></div>');
}

// Create and render the React app
const root = createRoot(rootElement);
root.render(<App />);
