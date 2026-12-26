import nodemailer, { type Transporter } from 'nodemailer';

export interface SendMailInput {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text?: string;
  html?: string;
}

export interface MailProvider {
  send: (mail: SendMailInput) => Promise<void>;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
}

export class NodemailerProvider implements MailProvider {
  private readonly transporter: Transporter;

  constructor(config: SmtpConfig) {
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      auth: config.user && config.pass ? { user: config.user, pass: config.pass } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }

  async send(mail: SendMailInput): Promise<void> {
    await this.transporter.sendMail({
      from: mail.from,
      to: mail.to,
      cc: mail.cc.length > 0 ? mail.cc : undefined,
      bcc: mail.bcc.length > 0 ? mail.bcc : undefined,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
  }
}
