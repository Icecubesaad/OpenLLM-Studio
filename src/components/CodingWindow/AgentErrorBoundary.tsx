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
        <div role="alert" className="flex flex-col items-center justify-center h-full bg-[#0b1118] p-8">
          <div className="max-w-md text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-full bg-[#f7a41d]/20 flex items-center justify-center">
              <svg className="w-6 h-6 text-[#f7a41d]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
              </svg>
            </div>
            <h2 className="text-lg font-semibold text-[#d6dfe9]">Something went wrong</h2>
            <p className="text-[13px] text-[#8d9cac] leading-relaxed">
              The coding agent encountered an unexpected error. Your session data is preserved.
            </p>
            {this.state.error && (
              <pre className="text-[11px] text-[#8d9cac] bg-[#101820] rounded-lg p-3 text-left overflow-auto max-h-[120px] border border-[rgba(214,228,243,0.07)]">
                {this.state.error.message}
              </pre>
            )}
            <div className="flex items-center justify-center gap-2">
              <button
                onClick={this.handleReload}
                className="click-scale px-4 py-2 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] text-[13px] font-medium rounded-lg transition-all"
              >
                Reload
              </button>
              <button
                onClick={() => void this.handleSendReport()}
                disabled={this.state.reportStatus === 'sending'}
                className="click-scale px-4 py-2 bg-[rgba(214,228,243,0.06)] hover:bg-[rgba(214,228,243,0.1)] text-[#d6dfe9] text-[13px] font-medium rounded-lg transition-all border border-[rgba(214,228,243,0.08)] disabled:opacity-50"
              >
                {this.state.reportStatus === 'sending'
                  ? 'Sending…'
                  : this.state.reportStatus === 'sent'
                    ? 'Report sent ✓'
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
