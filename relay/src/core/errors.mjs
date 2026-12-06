export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function badRequest(message) {
  return new HttpError(400, "bad_request", message);
}

export function notFound(message = "资源不存在") {
  return new HttpError(404, "not_found", message);
}

export function forbidden(message = "没有权限") {
  return new HttpError(403, "forbidden", message);
}
