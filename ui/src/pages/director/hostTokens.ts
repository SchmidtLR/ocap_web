const PREFIX = "ocap_director_host:";
const NAME_KEY = "ocap_director_name";

// localStorage, unlike the login token: a host who closes the tab by accident
// can still get back in control.

export const hostToken = (code: string): string | null => localStorage.getItem(PREFIX + code);
export const setHostToken = (code: string, token: string): void => localStorage.setItem(PREFIX + code, token);
export const forgetHostToken = (code: string): void => localStorage.removeItem(PREFIX + code);

/** Codes of the sessions this browser started. */
export const ownSessionCodes = (): string[] =>
  Object.keys(localStorage).filter((key) => key.startsWith(PREFIX)).map((key) => key.slice(PREFIX.length));

export const viewerName = (): string => localStorage.getItem(NAME_KEY) ?? "";
export const setViewerName = (name: string): void => localStorage.setItem(NAME_KEY, name);
