import nodemailer, { type Transporter } from "nodemailer";
import { getClientOrigins } from "./auth.js";

/**
 * Optional email notifications over SMTP (Gmail app password, Brevo, Mailtrap...).
 * When SMTP_HOST / SMTP_USER / SMTP_PASS are not set, sending is skipped and the
 * app keeps working with in-app notifications only.
 */

let transporter: Transporter | null = null;

export function isEmailConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter() {
  if (transporter) return transporter;
  const port = Number(process.env.SMTP_PORT || 465);
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
  });
  return transporter;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function clientLink(path: string) {
  const origin = getClientOrigins()[0];
  if (/^https?:\/\//i.test(path)) return path;
  return `${origin}${path.startsWith("/") ? path : `/${path}`}`;
}

export type EmailMessage = {
  to: string;
  name?: string;
  subject: string;
  heading: string;
  message: string;
  actionLabel?: string;
  actionPath?: string;
};

export function renderEmail(email: EmailMessage) {
  const url = email.actionPath ? clientLink(email.actionPath) : clientLink("/");
  const greeting = email.name ? `Hi ${email.name},` : "Hi,";
  const text = [
    greeting,
    "",
    email.heading,
    email.message,
    "",
    email.actionPath ? `${email.actionLabel ?? "Open CaterPro"}: ${url}` : url,
    "",
    "- The CaterPro team",
  ].join("\n");
  const html = `<!doctype html>
<html><body style="margin:0;background:#f4f1ea;font-family:Arial,Helvetica,sans-serif;color:#22211f">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1ea;padding:32px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden">
        <tr><td style="background:#3d543b;padding:22px 28px;color:#ffffff;font-size:22px;font-weight:bold">CaterPro</td></tr>
        <tr><td style="padding:28px">
          <p style="margin:0 0 12px;font-size:15px">${escapeHtml(greeting)}</p>
          <h1 style="margin:0 0 12px;font-size:20px;color:#3d543b">${escapeHtml(email.heading)}</h1>
          <p style="margin:0 0 24px;font-size:15px;line-height:22px;color:#4a4944">${escapeHtml(email.message)}</p>
          <a href="${escapeHtml(url)}" style="display:inline-block;background:#3d543b;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:999px;font-size:14px;font-weight:bold">${escapeHtml(email.actionLabel ?? "Open CaterPro")}</a>
        </td></tr>
        <tr><td style="padding:16px 28px;border-top:1px solid #ece8de;font-size:12px;color:#8a877e">You are receiving this because you have a CaterPro account. Booking updates are also shown in your dashboard notifications.</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  return { text, html };
}

/** Send one email. Never throws: email problems must not break the booking flow. */
export async function sendEmail(email: EmailMessage): Promise<boolean> {
  if (!isEmailConfigured() || !email.to) return false;
  const { text, html } = renderEmail(email);
  try {
    await getTransporter().sendMail({
      from: process.env.EMAIL_FROM || `CaterPro <${process.env.SMTP_USER}>`,
      to: email.name ? { name: email.name, address: email.to } : email.to,
      subject: email.subject,
      text,
      html,
    });
    return true;
  } catch (error) {
    console.error("Email notification failed:", error instanceof Error ? error.message : error);
    return false;
  }
}
