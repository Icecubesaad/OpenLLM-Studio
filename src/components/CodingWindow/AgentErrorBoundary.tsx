import React from 'react';
import { sendCrashReport } from '../../lib/updater';

interface AgentErrorBoundaryProps {
  children: React.ReactNode;
}

interface AgentErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  reportStatus: 'idle' | 'sending' | 'sent' | 'failed';
}

export class AgentErrorBoundary extends React.Component<AgentErrorBoundaryProps, AgentErrorBoundaryState> {
  constructor(props: AgentErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null, reportStatus: 'idle' };
  }

  static getDerivedStateFromError(error: Error): AgentErrorBoundaryState {
    return { hasError: true, error, reportStatus: 'idle' };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Rendering errors are contained for users. Keep rich diagnostics in dev
    // without shipping arbitrary error/session content to production DevTools.
    if (import.meta.env.DEV) {
      console.error('[AgentErrorBoundary] Caught error:', error, info);
    }
  }

  handleReload = () => {
    this.setState({ hasError: false, error: null });
  };

  // P0-3: crash-report sink for agent-session crashes too. sendCrashReport
  // never rejects, so this can never throw inside the error UI.
  handleSendReport = async () => {
    if (this.state.reportStatus === 'sending') return;
    this.setState({ reportStatus: 'sending' });
    const result = await sendCrashReport(
      `Error in coding agent: ${this.state.error?.message ?? 'Unknown error'}`,
    );
    this.setState({ reportStatus: result.ok ? 'sent' : 'failed' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div role="alert" className="flex flex-col items-center justify-center h-full bg-canvas p-8">
          <div className="w-full max-w-md text-center">
            <h2 className="font-display text-[22px] text-ink">Something went wrong</h2>
            <p className="mt-3 border-t border-hairline pt-4 text-[14px] text-ink-muted leading-relaxed">
              The coding agent encountered an unexpected error. Your session data is preserved.
            </p>
            {this.state.error && (
              <pre className="mt-4 text-[12px] text-ink-muted bg-canvas-inset rounded-md p-3 text-left overflow-auto max-h-[120px] border border-hairline">
                {this.state.error.message}
              </pre>
            )}
            <div className="mt-6 flex items-center justify-center gap-2">
              <button
                onClick={this.handleReload}
                className="btn-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral"
              >
                Reload
              </button>
              <button
                onClick={() => void this.handleSendReport()}
                disabled={this.state.reportStatus === 'sending'}
                className="btn-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
              >
                {this.state.reportStatus === 'sending'
                  ? 'Sending…'
                  : this.state.reportStatus === 'sent'
                    ? 'Report sent'
                    : this.state.reportStatus === 'failed'
                      ? 'Report failed — retry'
                      : 'Send report'}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
