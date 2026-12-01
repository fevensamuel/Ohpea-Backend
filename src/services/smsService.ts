/**
 * Provider-independent SMS boundary for OHPEA.
 * No provider is selected or contacted until OHPEA purchases/configures one.
 * Provider adapters can implement SmsProvider without changing application flows.
 */
export type SmsDeliveryStatus = 'sent' | 'failed' | 'not_configured';

export interface SmsSendResult {
  success: boolean;
  status: SmsDeliveryStatus;
  messageId?: string;
  error?: string;
}

export interface SmsProvider {
  readonly name: string;
  send(to: string, message: string): Promise<{ messageId?: string }>;
}

const SMS_TEMPLATES = [
  { key: 'registration_received', label: 'Registration received', envKey: 'SMS_TEMPLATE_REGISTRATION_RECEIVED', message: 'Dear {{fullName}}, your OHPEA membership application {{memberNo}} has been received. Your application is pending approval. We will notify you once it has been reviewed.' },
  { key: 'registration_approved', label: 'Registration approved', envKey: 'SMS_TEMPLATE_REGISTRATION_APPROVED', message: 'Dear {{fullName}}, congratulations! Your OHPEA membership application {{memberNo}} has been approved. Welcome to OHPEA.' },
  { key: 'payment_received', label: 'Payment received', message: 'Dear {{fullName}}, OHPEA received your contribution of {{amount}} ETB. Receipt: {{receiptNo}}.' },
  { key: 'payment_reminder', label: 'Payment reminder', message: 'Dear {{fullName}}, your OHPEA contribution is due. Please contact the office for payment details.' },
  { key: 'otp', label: 'Phone verification code', message: 'Your OHPEA verification code is {{code}}. It expires in {{minutes}} minutes.' },
];

class SmsService {
  // Deliberately unconfigured. A purchased provider adapter will be injected here later.
  private provider: SmsProvider | null = null;

  public configureProvider(provider: SmsProvider | null) {
    this.provider = provider;
  }

  public getStatus() {
    return {
      configured: Boolean(this.provider),
      enabled: Boolean(this.provider) && process.env.FEATURE_SMS === 'true',
      provider: this.provider?.name || 'Not configured',
      featureEnabled: process.env.FEATURE_SMS === 'true',
      message: this.provider
        ? 'An SMS provider is configured.'
        : 'No SMS provider has been purchased or configured. Messages are not sent.',
    };
  }

  public isEnabled(): boolean {
    return Boolean(this.provider) && process.env.FEATURE_SMS === 'true';
  }

  public getTemplates() {
    return SMS_TEMPLATES.map(({ envKey, ...template }) => ({
      ...template,
      message: process.env[envKey] || template.message,
    }));
  }

  public renderTemplate(key: string, variables: Record<string, string | number | null | undefined>): string {
    const template = this.getTemplates().find((item) => item.key === key);
    if (!template) throw new Error(`Unknown SMS template: ${key}`);
    return template.message.replace(/{{\s*([a-zA-Z0-9_]+)\s*}}/g, (_match, name: string) =>
      String(variables[name] ?? '')
    );
  }

  public async sendSms(_to: string, _message: string): Promise<SmsSendResult> {
    if (!this.isEnabled() || !this.provider) {
      return {
        success: false,
        status: 'not_configured',
        error: 'SMS is not available yet. Configure a purchased SMS provider before sending messages.',
      };
    }

    try {
      const result = await this.provider.send(_to, _message);
      return { success: true, status: 'sent', messageId: result.messageId };
    } catch (error) {
      return {
        success: false,
        status: 'failed',
        error: error instanceof Error ? error.message : 'SMS provider delivery failed',
      };
    }
  }
}

export const smsService = new SmsService();
