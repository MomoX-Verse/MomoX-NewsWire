/**
 * MomoX NewsWire v1.0 — Telegram Bot API Client
 * Handles sendMessage, sendPhoto with automatic broken-image fallback,
 * channel permission checks (getChatMember), rate-limit backoff (429 retry_after),
 * timeouts, and zero token exposure.
 */

import { DEFAULT_TELEGRAM_TIMEOUT_MS } from '../constants';
import type { TelegramApiResponse, TelegramChatMember } from '../types';
import { redactSecrets } from '../utils/logger';

export interface TelegramClientOptions {
  botToken: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

export interface SendMessageOptions {
  chatId: string | number;
  text: string;
  disableWebPagePreview?: boolean;
  disableNotification?: boolean;
}

export interface SendPhotoOptions {
  chatId: string | number;
  photoUrl: string;
  caption: string;
  fallbackText: string;
  disableNotification?: boolean;
}

export interface SendResult {
  ok: boolean;
  messageId?: number;
  usedPhotoFallback?: boolean;
  error?: string;
  errorCode?: number;
}

export class TelegramClient {
  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly botToken: string;

  constructor(options: TelegramClientOptions) {
    this.botToken = options.botToken;
    this.apiBase = `https://api.telegram.org/bot${options.botToken}`;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TELEGRAM_TIMEOUT_MS;
    this.maxRetries = Math.min(Math.max(options.maxRetries ?? 2, 0), 3);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(
    method: string,
    payload: Record<string, unknown>,
  ): Promise<TelegramApiResponse<T>> {
    let lastResponse: TelegramApiResponse<T> = {
      ok: false,
      description: 'Telegram request not executed',
    };

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchImpl(`${this.apiBase}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        let data: TelegramApiResponse<T>;
        try {
          data = (await res.json()) as TelegramApiResponse<T>;
        } catch {
          data = {
            ok: false,
            error_code: res.status,
            description: `Non-JSON response from Telegram (HTTP ${res.status})`,
          };
        }

        if (data.ok) {
          return data;
        }

        lastResponse = {
          ...data,
          description: data.description
            ? redactSecrets(data.description, [this.botToken])
            : `HTTP ${res.status}`,
        };

        // Respect Telegram 429 retry_after (bounded to <= 10s inside Worker)
        if (data.error_code === 429 && attempt < this.maxRetries) {
          const retrySec = Math.min(Math.max(data.parameters?.retry_after ?? 2, 1), 10);
          await new Promise((r) => setTimeout(r, retrySec * 1000));
          continue;
        }

        // Retry transient 5xx errors with bounded backoff
        if ((res.status >= 500 || (data.error_code ?? 0) >= 500) && attempt < this.maxRetries) {
          const backoffMs = Math.min(500 * 2 ** attempt, 2500);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }

        return lastResponse;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastResponse = {
          ok: false,
          description: redactSecrets(msg, [this.botToken]),
        };
        if (attempt < this.maxRetries) {
          await new Promise((r) => setTimeout(r, Math.min(500 * 2 ** attempt, 2000)));
          continue;
        }
        return lastResponse;
      } finally {
        clearTimeout(timer);
      }
    }

    return lastResponse;
  }

  async sendMessage(options: SendMessageOptions): Promise<SendResult> {
    const res = await this.request<{ message_id: number }>('sendMessage', {
      chat_id: options.chatId,
      text: options.text,
      parse_mode: 'HTML',
      disable_web_page_preview: options.disableWebPagePreview ?? false,
      disable_notification: options.disableNotification ?? false,
    });

    if (res.ok && res.result) {
      return { ok: true, messageId: res.result.message_id };
    }
    return {
      ok: false,
      error: res.description ?? 'Failed to send Telegram message',
      errorCode: res.error_code,
    };
  }

  /**
   * Attempts to send a photo with HTML caption; if Telegram rejects the remote image
   * (broken image URL, wrong content type, oversized image), automatically falls back
   * to a clean HTML text message.
   */
  async sendPhotoWithFallback(options: SendPhotoOptions): Promise<SendResult> {
    const photoRes = await this.request<{ message_id: number }>('sendPhoto', {
      chat_id: options.chatId,
      photo: options.photoUrl,
      caption: options.caption,
      parse_mode: 'HTML',
      disable_notification: options.disableNotification ?? false,
    });

    if (photoRes.ok && photoRes.result) {
      return { ok: true, messageId: photoRes.result.message_id, usedPhotoFallback: false };
    }

    // If permission/chat error (403/401), do not bother falling back
    if (photoRes.error_code === 401 || photoRes.error_code === 403) {
      return {
        ok: false,
        error: photoRes.description ?? 'Bot lacks permission to post in channel',
        errorCode: photoRes.error_code,
      };
    }

    // Fallback to text message on broken image / 400 media error
    const fallbackRes = await this.sendMessage({
      chatId: options.chatId,
      text: options.fallbackText,
      disableWebPagePreview: false,
      disableNotification: options.disableNotification,
    });

    return {
      ...fallbackRes,
      usedPhotoFallback: fallbackRes.ok,
    };
  }

  async getMe(): Promise<{ ok: boolean; id?: number; username?: string; error?: string }> {
    const res = await this.request<{ id: number; username?: string }>('getMe', {});
    if (res.ok && res.result) {
      return { ok: true, id: res.result.id, username: res.result.username };
    }
    return { ok: false, error: res.description };
  }

  /**
   * Verifies that the bot is an administrator in `channelId` with posting permissions.
   */
  async verifyChannelPostPermission(channelId: string): Promise<{
    allowed: boolean;
    reason?: string;
  }> {
    const me = await this.getMe();
    if (!me.ok || !me.id) {
      return { allowed: false, reason: `Could not verify bot identity: ${me.error ?? 'unknown error'}` };
    }

    const memberRes = await this.request<TelegramChatMember>('getChatMember', {
      chat_id: channelId,
      user_id: me.id,
    });

    if (!memberRes.ok || !memberRes.result) {
      return {
        allowed: false,
        reason: memberRes.description ?? 'Bot is not a member of this channel or channel ID is invalid',
      };
    }

    const { status, can_post_messages } = memberRes.result;
    if (status === 'creator') {
      return { allowed: true };
    }
    if (status === 'administrator') {
      if (can_post_messages === false) {
        return { allowed: false, reason: 'Bot is an admin but lacks the "Post Messages" permission' };
      }
      return { allowed: true };
    }

    return {
      allowed: false,
      reason: `Bot status in channel is "${status}" (must be administrator with Post Messages enabled)`,
    };
  }
}
