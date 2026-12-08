import type { FoundMarker } from './types.ts';

/** Error with a message meant for the user (German), optionally with the markers found so far. */
export class UserError extends Error {
  found: FoundMarker[];
  constructor(message: string, found: FoundMarker[] = []) {
    super(message);
    this.name = 'UserError';
    this.found = found;
  }
}

export const userError = (msg: string, found?: FoundMarker[]): UserError => new UserError(msg, found);
