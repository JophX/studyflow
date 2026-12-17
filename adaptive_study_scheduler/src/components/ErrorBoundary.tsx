import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('StudyFlow Error Boundary caught an error:', error, errorInfo);
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null });
    window.location.reload();
  };

  private handleClearStorageAndReset = () => {
    try {
      localStorage.clear();
    } catch {}
    this.setState({ hasError: false, error: null });
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-ground p-6 text-ink">
          <div className="w-full max-w-md space-y-4 rounded-surface border border-rule bg-surface p-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-surface bg-attention-soft text-attention">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-title font-semibold">Something went wrong</h2>
              <p className="mt-1 text-small text-muted">
                {this.state.error?.message || 'An unexpected rendering error occurred.'}
              </p>
            </div>
            <div className="flex flex-col gap-2 pt-2">
              <button
                onClick={this.handleReset}
                className="flex h-9 items-center justify-center gap-2 rounded-control bg-ink px-4 text-small font-medium text-on-ink hover:opacity-90"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Reload</span>
              </button>
              <button
                onClick={this.handleClearStorageAndReset}
                className="h-9 rounded-control border border-rule px-4 text-small font-medium text-muted hover:bg-sunk hover:text-ink"
              >
                Reset this browser's display settings and reload
              </button>
            </div>
            <p className="text-caption text-faint">Your courses, work and plan are stored on the server; the reset only clears the theme and width kept in this browser.</p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
