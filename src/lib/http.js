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

/** data[key] when it is an array. Anything else is a failed read (502), never an empty list. */
export function list(data, key, what) {
  const v = data?.[key];
  if (!Array.isArray(v)) throw new HttpError(what, 502);
  return v;
}
