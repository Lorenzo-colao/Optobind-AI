import * as React from "react";
import { AlertTriangle, Copy, RotateCcw } from "lucide-react";
import { Button } from "./Button";

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode; label?: string },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode; label?: string }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    const msg = this.state.error.message || "Erreur inattendue de rendu";
    const stack = this.state.error.stack || msg;
    return (
      <div className="flex h-full min-h-[220px] w-full flex-col items-center justify-center p-6 text-center">
        <div className="max-w-md rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5">
          <AlertTriangle className="mx-auto mb-3 h-5 w-5 text-[var(--status-fail)]" />
          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
            {this.props.label ? `Module interrompu : ${this.props.label}` : "Ce panneau a rencontré une erreur"}
          </h3>
          <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">{msg}</p>
          <details className="mt-3 text-left">
            <summary className="cursor-pointer text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
              Détails techniques
            </summary>
            <pre className="mt-2 max-h-36 overflow-auto rounded bg-[var(--bg-subtle)] p-2 font-mono-num text-[11px] text-[var(--text-muted)]">
              {stack}
            </pre>
          </details>
          <div className="mt-4 flex items-center justify-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => navigator.clipboard?.writeText(stack)}
            >
              <Copy className="h-3.5 w-3.5" />
              Copier le diagnostic
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => this.setState({ error: null })}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Réessayer
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
