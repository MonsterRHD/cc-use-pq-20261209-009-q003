export class ServiceError extends Error {
  constructor(status, body) {
    super(body.message);
    this.status = status;
    this.code = body.error;
  }
}

async function request(path, settings) {
  const response = await fetch('/api/' + path, settings);
  const body = await response.json();
  if (!response.ok) throw new ServiceError(response.status, body);
  return body;
}

export function read(path, values = {}, signal) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== '' && value !== null && value !== undefined) query.set(key, value);
  }
  return request(path + (query.size ? '?' + query : ''), { signal });
}

export function write(path, value) {
  const operation = crypto.randomUUID().replaceAll('-', '').toUpperCase();
  const settings = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation, ...value }),
  };
  // Keep the operation identity if a transport failure hides the first response.
  return request(path, settings).catch(error => {
    if (error instanceof TypeError) return request(path, settings);
    throw error;
  });
}
