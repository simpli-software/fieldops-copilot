// Request helpers shared by the service layer and the automatic triage path.

export class HttpError extends Error {
  constructor(what, status) {
    super(`${what} failed with HTTP ${status}`);
    this.status = status;
  }
}

export async function json(res, what) {
  // Status only: never echo response bodies, they can hold customer data.
  if (!res.ok) throw new HttpError(what, res.status);
  return res.status === 204 ? null : res.json();
}

export const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };
