import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

// Ports that fetch (undici) refuses to connect to ("bad port"); Windows can hand one out as a random port.
const BAD = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

/** Listens on a random local port that fetch can reach, and returns the base URL. */
export async function listen(server: Server): Promise<string> {
  for (;;) {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    if (!BAD.has(port)) return `http://127.0.0.1:${port}`;
    await new Promise<void>((r) => server.close(() => r()));
  }
}
