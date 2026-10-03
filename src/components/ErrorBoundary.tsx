import React from 'react';
import { sendCrashReport } from '../lib/updater';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Optional short label shown in the fallback (e.g. "Chat", "Settings"). */
  label?: string;
  /** When true, use a compact in-page fallback instead of full-window layout. */
  compact?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  reportStatus: 'idle' | 'sending' | 'sent' | 'failed';
}

/**
 * Top-level / per-page React error boundary.
 * Catches render crashes (malformed markdown, null .map, bad JSON) so the
 * whole app never white-screens for 500-user beta traffic.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null, reportStatus: 'idle' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error, reportStatus: 'idle' };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(`[ErrorBoundary${this.props.label ? `:${this.props.label}` : ''}]`, error, info);
  }

  handleReload = () => {
    this.setState({ hasError: false, error: null });
  };

  handleHardReload = () => {
    window.location.reload();
  };

  // P0-3: send a crash report to the sink. Never blocks the UI — the sink is
  // best-effort and sendCrashReport never rejects.
  handleSendReport = async () => {
    if (this.state.reportStatus === 'sending') return;
    this.setState({ reportStatus: 'sending' });
    const context = this.props.label
      ? `Error in ${this.props.label}: ${this.state.error?.message ?? 'Unknown error'}`
      : this.state.error?.message ?? 'Unknown error';
    const result = await sendCrashReport(context);
    this.setState({ reportStatus: result.ok ? 'sent' : 'failed' });
  };

  render() {
    if (this.state.hasError) {
      const title = this.props.label
        ? `Something went wrong in ${this.props.label}`
        : 'Something went wrong';
      const wrapperClass = this.props.compact
        ? 'flex flex-col items-center justify-center h-full min-h-[200px] bg-[#0b1118] p-6'
        : 'flex flex-col items-center justify-center h-full min-h-screen bg-[#0b1118] p-8';

      return (
        <div className={wrapperClass} role="alert">
          <div className="max-w-md text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-full bg-[#f7a41d]/20 flex items-center justify-center">
              <svg className="w-6 h-6 text-[#f7a41d]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
              </svg>
            </div>
            <h2 className="text-lg font-semibold text-[#d6dfe9]">{title}</h2>
            <p className="text-[13px] text-[#8d9cac] leading-relaxed">
              An unexpected error occurred. Your data is preserved — try recovering below.
            </p>
            {this.state.error && (
              <pre className="text-[11px] text-[#8FA1B8] bg-[#101820] rounded-lg p-3 text-left overflow-auto max-h-[120px] border border-[rgba(214,228,243,0.07)]">
                {this.state.error.message}
              </pre>
            )}
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={this.handleReload}
                className="click-scale px-4 py-2 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] text-[13px] font-medium rounded-lg transition-all"
              >
                Try again
              </button>
              <button
                type="button"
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
              {!this.props.compact && (
                <button
                  type="button"
                  onClick={this.handleHardReload}
                  className="click-scale px-4 py-2 bg-[rgba(214,228,243,0.06)] hover:bg-[rgba(214,228,243,0.1)] text-[#d6dfe9] text-[13px] font-medium rounded-lg transition-all border border-[rgba(214,228,243,0.08)]"
                >
                  Reload app
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
