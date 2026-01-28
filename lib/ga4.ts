import { NextRequest } from "next/server";

export type GAConfig = {
  measurementId: string;
  apiSecret: string;
  timeoutMs: number;
  asyncSend: boolean;
};

export class GA4Client {
  private measurementId: string;
  private apiSecret: string;
  private timeoutMs: number;
  private asyncSend: boolean;

  constructor(cfg: GAConfig) {
    this.measurementId = cfg.measurementId;
    this.apiSecret = cfg.apiSecret;
    this.timeoutMs = cfg.timeoutMs > 0 ? cfg.timeoutMs : 3000;
    this.asyncSend = cfg.asyncSend;
  }

  async sendEvent(req: NextRequest, pageTitle: string, pageLocation: string) {
    if (!this.measurementId || !this.apiSecret) {
      return;
    }
    const payload = buildGA4Payload(req, pageTitle, pageLocation);
    const doSend = async () => {
      try {
        const search = new URLSearchParams({
          measurement_id: this.measurementId,
          api_secret: this.apiSecret,
        });
        if (payload.ip_override) {
          search.set("ip_override", payload.ip_override);
        }
        if (payload.ua) {
          search.set("ua", payload.ua);
        }
        const endpoint = `https://www.google-analytics.com/mp/collect?${search.toString()}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload.body),
          signal: controller.signal,
        });
        clearTimeout(timer);
      } catch (err) {
        console.error("ga4 send failed", err);
      }
    };

    if (this.asyncSend) {
      void doSend();
      return;
    }
    await doSend();
  }
}

export function createGAClient(cfg: GAConfig | null) {
  if (!cfg || !cfg.measurementId || !cfg.apiSecret) return null;
  return new GA4Client(cfg);
}

function buildGA4Payload(req: NextRequest, pageTitle: string, pageLocation: string) {
  const clientId = extractGAClientId(req);
  const ipOverride = resolveClientIP(req);
  const ua = req.headers.get("user-agent") || "";
  return {
    body: {
      client_id: clientId,
      events: [
        {
          name: "page_view",
          params: {
            page_title: pageTitle,
            page_location: pageLocation,
          },
        },
      ],
    },
    ip_override: ipOverride,
    ua,
  };
}

function extractGAClientId(req: NextRequest) {
  const cookie = req.cookies.get("_ga")?.value?.trim();
  if (cookie) {
    let val = cookie;
    if (val.startsWith("GA")) {
      const parts = val.split(".");
      if (parts.length > 2) {
        val = parts.slice(2).join(".");
      }
    }
    if (val) return val;
  }
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
}

function resolveClientIP(req: NextRequest) {
  const xff = req.headers.get("x-forwarded-for") || "";
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  return "";
}
