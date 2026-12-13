import axios from "axios";
import { expect } from "vitest";

export const API_URL = process.env.API_URL || "http://localhost:3000/v1";
export const http = axios.create({ validateStatus: () => true });
export const headers = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Creates a two-option task as `token`'s user; `body` is merged into the request (e.g. maxSubmissions). */
export async function task(
  token: string,
  signature = `manual-test-${crypto.randomUUID()}`,
  body: Record<string, unknown> = {},
) {
  const result = await http.post(
    `${API_URL}/users/task`,
    {
      signature,
      options: [
        { imageUrl: "https://example.com/a.jpg" },
        { imageUrl: "https://example.com/b.jpg" },
      ],
      ...body,
    },
    { headers: headers(token) },
  );
  expect(result.status).toBe(200);
  const detail = await http.get(`${API_URL}/users/task`, {
    params: { taskId: result.data.id },
    headers: headers(token),
  });
  expect(detail.status).toBe(200);
  return { taskId: result.data.id as number, optionId: detail.data.options[0].id as number };
}
