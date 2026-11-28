import * as vscode from 'vscode';
import { ExtensionMessage, WebviewMessage, ModelAssignments, ModelRole } from '../shared/types';

export class SidebarViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly onWebviewMessage: (message: WebviewMessage) => void
  ) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
    };

    webviewView.webview.html = this.getHtmlForWebview(webviewView.webview);

    // Handle messages from the webview
    webviewView.webview.onDidReceiveMessage((message: WebviewMessage) => {
      this.handleWebviewMessage(message);
    });
  }

  /**
   * Handle incoming messages from the WebView.
   * Dispatches messages to the appropriate handler via the callback.
   * Supports: SELECT_MODEL, REFRESH_MODELS, APPLY_CONFIG, START_AGENT_MODE,
   * STOP_AGENT_MODE, OPEN_DESKTOP_APP, WEBVIEW_READY
   */
  handleWebviewMessage(message: WebviewMessage): void {
    this.onWebviewMessage(message);
  }

  postMessage(message: ExtensionMessage): void {
    if (this.view) {
      this.view.webview.postMessage(message);
    }
  }

  getAssignments(): ModelAssignments {
    return {
      chatModel: this.context.workspaceState.get('openllmStudio.chatModel') || null,
      autocompleteModel: this.context.workspaceState.get('openllmStudio.autocompleteModel') || null,
      agentModel: this.context.workspaceState.get('openllmStudio.agentModel') || null,
    };
  }

  async setModelAssignment(role: ModelRole, modelName: string | null): Promise<void> {
    const key = `openllmStudio.${role}Model`;
    await this.context.workspaceState.update(key, modelName);
  }

  private getHtmlForWebview(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js')
    );

    // Nonce for Content Security Policy
    const nonce = getNonce();

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${webview.cspSource} 'unsafe-inline';">
  <title>OpenLLM-Studio Connect</title>
  <style>
    body {
      padding: 0;
      margin: 0;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background-color: var(--vscode-editor-background);
    }
  </style>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
