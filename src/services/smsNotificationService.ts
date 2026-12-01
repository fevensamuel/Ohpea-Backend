/**
 * Transactional SMS notifications for public registration lifecycle events.
 * Delivery is provider-independent and is recorded even while no provider is configured.
 */
import { smsService } from './smsService.js';
import { dbOperations } from '../backend/database.js';

export type RegistrationSmsEvent = 'registration_received' | 'registration_approved';

export async function sendRegistrationSms(
  event: RegistrationSmsEvent,
  input: { memberId: string; phone: string; fullName: string; memberNo: string }
) {
  if (!input.phone) return { success: false, status: 'not_configured' as const, error: 'No primary phone number is available.' };

  const message = smsService.renderTemplate(event, {
    fullName: input.fullName,
    memberNo: input.memberNo,
  });
  const result = await smsService.sendSms(input.phone, message);

  try {
    await dbOperations.createSmsLog({
      memberId: input.memberId,
      phone: input.phone,
      message,
      status: result.status,
      providerMessageId: result.messageId,
      error: result.error,
    });
  } catch (error) {
    // A notification-log failure must never undo a committed registration or approval.
    console.error(`[SMS] Could not record ${event} notification:`, error);
  }

  if (result.status === 'not_configured') {
    console.info(`[SMS] ${event} for ${input.memberNo} recorded as not_configured; no message was sent.`);
  }
  return result;
}
