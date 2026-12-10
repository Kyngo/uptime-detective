import nodemailer from 'nodemailer';
import { z } from 'zod';
import { resolveDestination } from '../outbound-network.js';
import { escapeHtml } from '../telegram/format.js';
import type { NotificationPayload } from './dispatcher.js';

const emailConfig = z.object({
  to: z.string().trim().min(1),
  from: z.string().min(1).optional(),
  smtp_host: z.string().trim().min(1).optional(),
  smtp_port: z.number().int().min(1).max(65535).optional(),
  smtp_user: z.string().optional(),
  smtp_pass: z.string().optional(),
  smtp_secure: z.boolean().optional(),
});

export async function sendEmail(input: unknown, payload: NotificationPayload): Promise<void> {
  const config = emailConfig.parse(input);
  const usesGlobalTransport = config.smtp_host === undefined;
  const host = usesGlobalTransport ? process.env.SMTP_HOST : config.smtp_host;
  const port = usesGlobalTransport ? Number(process.env.SMTP_PORT || '587') : (config.smtp_port ?? 587);
  const user = usesGlobalTransport ? process.env.SMTP_USER : config.smtp_user;
  const pass = usesGlobalTransport ? process.env.SMTP_PASS : config.smtp_pass;
  const from = config.from || process.env.SMTP_FROM || 'Uptime Detective <noreply@localhost>';

  if (!host) throw new Error('SMTP not configured (no host)');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SMTP port');

  const transporter = nodemailer.createTransport({
    host: await resolveDestination(host),
    port,
    secure: port === 465 || (!usesGlobalTransport && config.smtp_secure === true),
    requireTLS: true,
    tls: { servername: host },
    auth: user ? { user, pass } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  const isDown = payload.event === 'down';
  const emoji = isDown ? '🔴' : '🟢';
  const statusText = isDown ? 'DOWN' : 'RECOVERED';

  const subject = `${emoji} [${statusText}] ${payload.monitor_name}`;

  const html = `
    <div style="font-family: -apple-system, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background: ${isDown ? '#fee2e2' : '#d1fae5'}; padding: 16px; border-radius: 8px; margin-bottom: 16px;">
        <h2 style="margin: 0; color: ${isDown ? '#991b1b' : '#065f46'};">
          ${emoji} ${escapeHtml(payload.monitor_name)} is ${statusText}
        </h2>
      </div>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 8px 0; color: #666;">Monitor</td><td style="padding: 8px 0;">${escapeHtml(payload.monitor_name)}</td></tr>
        <tr><td style="padding: 8px 0; color: #666;">Type</td><td style="padding: 8px 0;">${payload.monitor_type.toUpperCase()}</td></tr>
        <tr><td style="padding: 8px 0; color: #666;">Target</td><td style="padding: 8px 0;">${escapeHtml(payload.target)}</td></tr>
        <tr><td style="padding: 8px 0; color: #666;">Status</td><td style="padding: 8px 0; font-weight: bold; color: ${isDown ? '#dc2626' : '#16a34a'};">${statusText}</td></tr>
        ${payload.message ? `<tr><td style="padding: 8px 0; color: #666;">Message</td><td style="padding: 8px 0;">${escapeHtml(payload.message)}</td></tr>` : ''}
        ${payload.response_time ? `<tr><td style="padding: 8px 0; color: #666;">Response Time</td><td style="padding: 8px 0;">${payload.response_time}ms</td></tr>` : ''}
        <tr><td style="padding: 8px 0; color: #666;">Time</td><td style="padding: 8px 0;">${payload.timestamp}</td></tr>
      </table>
      <p style="margin-top: 24px; font-size: 12px; color: #999;">Sent by Uptime Detective</p>
    </div>
  `;

  await transporter.sendMail({ from, to: config.to, subject, html });
}
