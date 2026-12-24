import { KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { type FormEvent, useState } from 'react';

import { verifyApiToken } from '../lib/auth';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

interface TokenGateProps {
  /** Explanation shown after a previously stored token was rejected. */
  notice?: string | null;
  onAuthenticated: (token: string) => void;
}

export function TokenGate({ notice, onAuthenticated }: TokenGateProps) {
  const [value, setValue] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidate = value.trim();
    if (!candidate) {
      setError('Enter the API access token.');
      return;
    }

    setChecking(true);
    setError(null);
    const result = await verifyApiToken(candidate);
    if (result.ok) {
      onAuthenticated(candidate);
      return;
    }
    setChecking(false);
    setError(result.message);
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-5 antialiased">
      <div className="w-full max-w-md space-y-5">
        <div className="flex items-center justify-center gap-2.5">
          <div className="size-9 rounded-lg bg-primary/10 border border-primary/30 flex items-center justify-center">
            <ShieldCheck className="size-5 text-primary" />
          </div>
          <div>
            <div className="font-semibold text-lg tracking-tight text-foreground leading-none">
              Sequent
            </div>
            <div className="text-[11px] text-muted-foreground mt-1">
              Workflow engine control plane
            </div>
          </div>
        </div>

        <Card>
          <CardHeader className="gap-1.5">
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-primary" />
              API access token required
            </CardTitle>
            <CardDescription>
              This dashboard can start, replay, and recover workflow executions. Enter the shared
              token configured on the server to unlock it.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-3">
              <label
                htmlFor="sequent-api-token"
                className="block text-xs font-medium text-foreground"
              >
                Access token
              </label>
              <input
                id="sequent-api-token"
                name="token"
                type="password"
                autoComplete="off"
                autoFocus
                spellCheck={false}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder="Paste SEQUENT_API_TOKEN"
                disabled={checking}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'sequent-api-token-error' : undefined}
                className="w-full h-9 bg-background border border-border rounded-lg px-3 text-sm text-foreground placeholder:text-muted-foreground outline-none focus:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 transition-colors disabled:opacity-60"
              />

              {notice && !error && (
                <p
                  role="status"
                  className="text-xs text-amber-600 dark:text-amber-400 leading-relaxed"
                >
                  {notice}
                </p>
              )}
              {error && (
                <p
                  id="sequent-api-token-error"
                  role="alert"
                  className="text-xs text-rose-600 dark:text-rose-400 leading-relaxed"
                >
                  {error}
                </p>
              )}

              <Button
                type="submit"
                className="w-full h-9 text-xs"
                disabled={checking || value.trim().length === 0}
              >
                {checking ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    Verifying token…
                  </>
                ) : (
                  <>
                    <KeyRound className="size-3.5" />
                    Unlock dashboard
                  </>
                )}
              </Button>
            </form>

            <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
              The token is stored only in this browser&apos;s local storage and sent to this server
              as an Authorization header (never as a URL parameter). It is not embedded in the
              page&apos;s HTML or JavaScript bundles.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
