import React from 'react';
import { sendCrashReport } from '../lib/updater';
import { BrandMark } from './brand/BrandMark';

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
    this.setState({ hasError: false, error: null, reportStatus: 'idle' });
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
        ? 'flex h-full min-h-[200px] flex-col items-center justify-center bg-[#141413] p-6'
        : 'flex h-full min-h-screen flex-col items-center justify-center bg-[#141413] p-8';

      return (
        <div className={wrapperClass} role="alert">
          <div className="w-full max-w-md space-y-4">
            <BrandMark size={28} />
            <h2 className="font-display text-[20px] text-[#faf9f5]">{title}</h2>
            <p className="text-[13px] leading-relaxed text-[#a09d96]">
              Your data is safe. Try again, and send a report if it keeps happening.
            </p>
            {this.state.error && (
              <pre className="max-h-[120px] overflow-auto whitespace-pre-wrap break-words rounded-[10px] border border-[rgba(250,249,245,0.07)] bg-[#0e0e0d] p-3 font-mono text-[11px] text-[#a09d96]">
                {this.state.error.message}
              </pre>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={this.handleReload}
                className="rounded-[10px] bg-[#C15F3C] px-4 py-2 text-[13px] font-medium text-[#ffffff] transition-colors hover:bg-[#A84E2F] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D47A5A]"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={() => void this.handleSendReport()}
                disabled={this.state.reportStatus === 'sending'}
                className="rounded-[10px] border border-[rgba(250,249,245,0.12)] px-4 py-2 text-[13px] text-[#e8e4dc] transition-colors hover:bg-[rgba(250,249,245,0.06)] disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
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
                  className="rounded-[10px] border border-[rgba(250,249,245,0.12)] px-4 py-2 text-[13px] text-[#e8e4dc] transition-colors hover:bg-[rgba(250,249,245,0.06)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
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
