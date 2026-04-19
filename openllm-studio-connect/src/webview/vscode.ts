import { WebviewMessage } from '../shared/types';

// acquireVsCodeApi() can only be called ONCE per WebView context.
// All components must import from this module instead of calling it directly.
declare const acquireVsCodeApi: () => {
  postMessage: (message: WebviewMessage) => void;
};

export const vscode = acquireVsCodeApi();
