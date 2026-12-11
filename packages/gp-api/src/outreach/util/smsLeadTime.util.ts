export const SMS_LEAD_TIME_HOURS_AUTO_APPROVE = 24
export const SMS_LEAD_TIME_HOURS_STAFF_REVIEW = 48

export const smsLeadTimeHours = (autoApprove: boolean): number =>
  autoApprove
    ? SMS_LEAD_TIME_HOURS_AUTO_APPROVE
    : SMS_LEAD_TIME_HOURS_STAFF_REVIEW
