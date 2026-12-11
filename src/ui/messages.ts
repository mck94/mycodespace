import * as vscode from 'vscode';
import { CancelledError } from '../core/git.ts';
import { UserError, type Text } from '../core/text.ts';

const { t } = vscode.l10n;

export function translate({ template, args }: Text): string {
  return t(template, ...args);
}

/** Runs a command body, showing failures instead of losing them. */
export async function report(log: vscode.LogOutputChannel, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    if (error instanceof CancelledError) return;
    log.error(error instanceof Error ? error : String(error));
    if (error instanceof UserError) {
      void vscode.window.showErrorMessage(translate(error.text));
      return;
    }
    const showLog = t('Show Log');
    const choice = await vscode.window.showErrorMessage(t('Something went wrong. The log has the details.'), showLog);
    if (choice === showLog) log.show();
  }
}

/** Cancellable notification whose signal stops the underlying git process. */
export function withProgress<T>(
  title: string,
  body: (options: { signal: AbortSignal; onProgress: (line: string) => void }) => Promise<T>,
): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    (progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      return body({ signal: controller.signal, onProgress: (message) => progress.report({ message }) });
    },
  );
}
