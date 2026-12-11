/**
 * User-facing text from modules that do not know about VS Code.
 * The English template doubles as the translation key, so the UI can localise it.
 */
export interface Text {
  template: string;
  args: string[];
}

export function text(template: string, ...args: string[]): Text {
  return { template, args };
}

export function format({ template, args }: Text): string {
  return template.replace(/\{(\d+)\}/g, (match, index) => args[Number(index)] ?? match);
}

/** An expected failure that the user can understand and act on. */
export class UserError extends Error {
  readonly text: Text;

  constructor(value: Text) {
    super(format(value));
    this.name = 'UserError';
    this.text = value;
  }
}
