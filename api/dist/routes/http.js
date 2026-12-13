import { ApiError } from "../application/errors.js";
export function json(response, status, body) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
}
export async function readJson(request) {
    if (!request.headers['content-type']?.toLowerCase().startsWith('application/json'))
        throw new ApiError(415, 'INVALID_INPUT', 'Send a JSON request.');
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let failed = false;
        request.on('data', (chunk) => {
            size += chunk.length;
            if (size > 16384) {
                if (!failed)
                    reject(new ApiError(413, 'INVALID_INPUT', 'Request is too large.'));
                failed = true;
                return;
            }
            if (!failed)
                chunks.push(chunk);
        });
        request.on('end', () => {
            if (failed)
                return;
            try {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                if (!body || typeof body !== 'object' || Array.isArray(body))
                    throw new Error();
                resolve(body);
            }
            catch {
                reject(new ApiError(400, 'INVALID_INPUT', 'Enter valid form data.'));
            }
        });
        request.on('error', reject);
        request.on('aborted', () => reject(new ApiError(400, 'INVALID_INPUT', 'Request was interrupted.')));
    });
}
