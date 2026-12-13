/**
 * Extra facts for the AI assistant ("Mohamed's AI Assistant").
 *
 * Most of what the assistant knows is read automatically from the rest of the
 * portfolio (projects, skills, education, services, contact). Use this file only
 * for facts that are not shown elsewhere on the site.
 *
 * Keep every entry true and current: the assistant repeats these to recruiters.
 * Leave a field as `null` when you don't want the assistant to say anything about it;
 * it will then tell visitors the information isn't available and point them to the contact section.
 */
export const assistantFacts = {
  /**
   * General availability, as shown on the site (hero badge "Open to opportunities").
   * Update it whenever your situation changes.
   */
  availability: "Open to opportunities (as stated on the portfolio). No start date or duration is published.",

  /**
   * Final-year internship (PFE) availability, e.g.
   * "Looking for a 6-month PFE internship starting February 2027, in Tunisia or remote."
   * `null` means: no PFE details are published.
   */
  pfeInternship:
    "Yes: Mohamed is currently looking for a PFE (final-year) internship for his Master's in E-Business. " +
      "Dates: it can start no earlier than January 27, 2027 and must end no later than June 8, 2027. " +
      "Maximum duration: 4 months. Preferred start date, if possible: February 8, 2027. " +
      "Location and work mode: on-site or hybrid only in Tunis; remote only for companies elsewhere in Tunisia or abroad (international). " +
      "Invite the visitor to contact him to discuss it." as
      | string
      | null,

  /** Languages Mohamed speaks, e.g. "Arabic (native), French (fluent), English (professional)". */
  spokenLanguages: null as string | null,
};
