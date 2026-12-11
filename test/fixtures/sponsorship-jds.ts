/**
 * Sentences from real Summer/Fall 2027 internship postings (fetched December 2026) that the
 * vanshb03 / SimplifyJobs lists carry. SimplifyJobs marked every one of the flagged ones "Other".
 */
export const NO_SPONSORSHIP_REAL = {
  // Q2, Software Engineer Intern (Workday)
  q2: 'Applicants must be authorized to work for any employer in the U.S. We are unable to sponsor or take over sponsorship of an employment Visa at this time.',
  // Sonatype, Software Engineer Intern (Lever)
  sonatype: '• Currently a junior or senior enrolled in a Computer Science or related program\n• Authorized to work in the United States without sponsorship\n• This is a Hybrid Internship',
  // CACI, Software Development Intern (Workday)
  caci: 'Must be legally authorized to work in the United States without the need for employer sponsorship, now or at any time in the future',
};

export const CITIZENSHIP_REAL = {
  // Firefly Aerospace, Software Engineering Intern (Workday) - ITAR
  firefly: 'To conform to U.S. Government space technology export regulations, including the International Traffic in Arms Regulations (ITAR) you must be a U.S. citizen, lawful permanent resident of the U.S., protected individual as defined by 8 U.S.C. 1324b(a)(3), or eligible to obtain the required authorizations from the U.S. Department of State.',
  // Stratolaunch, BI & Systems Analyst Intern (Greenhouse)
  stratolaunch: '- This is a remote-eligible internship.\n- Applicants must be a U.S. citizen or Green Card holder to be considered for this role.',
  // Anduril, Firmware Engineer Intern (Greenhouse) - vanshb03 did not mark this one
  anduril: 'Must be a U.S. Person due to required access to U.S. export-controlled information or facilities; U.S. clearance eligibility may be required depending on program.',
  // CACI header block (Workday)
  caciHeader: 'Job Category: Intern/Co-op\nTime Type: Part time\nMinimum Clearance Required to Start: Public Trust\nEmployee Type: Part-Time On-Call',
};

/** Real postings that say nothing limiting, or only EEO / export boilerplate. Must stay unflagged. */
export const CLEAN_REAL = {
  // Stratolaunch EEO footer
  stratolaunchEeo: 'We encourage people from all walks of life to apply, without regard to race, color, religion, sex, sexual orientation, gender identity, national origin, protected veteran status, disability or any other characteristic protected by law. For purposes of transparency, U.S. Citizenship may be required for some positions with a government clearance and certain other restricted positions.',
  // Firefly EEO footer
  fireflyEeo: 'Firefly Aerospace, Inc. is an Equal Opportunity Employer; employment with Firefly is governed based on merit, competence and qualifications and will not be influenced in any manner by race, color, religion, gender, national origin/ethnicity, veteran status, disability status, age.',
  // Tenstorrent AI Software Intern: EAR deemed-export notice, not a citizenship requirement
  tenstorrent: 'This offer of employment is contingent upon the applicant being eligible to access U.S. export-controlled technology. Due to U.S. export laws, including those codified in the U.S. Export Administration Regulations (EAR), the Company is required to ensure compliance with these laws when transferring technology to nationals of certain countries (such as EAR Country Groups D:1, E1, and E2). As the position offered will have direct and/or indirect access to information, systems, or technologies subject to these laws, the offer may be contingent upon your citizenship/permanent residency status or ability to obtain prior license approval from the U.S. Commerce Department or applicable federal agency.',
  // KLA AI/ML Engineering Intern
  kla: 'Currently pursuing a BS, MS, or PhD in Computer Science, Data Science, or related field. To ensure a fair and consistent evaluation, the use of AI, recording tools or other technologies to generate, suggest or provide responses during interviews is not permitted unless explicitly approved in advance. KLA is proud to be an Equal Opportunity Employer.',
  // CACI EEO footer
  caciEeo: 'All qualified applicants will receive consideration for employment without regard to race, color, religion, sex, pregnancy, sexual orientation, age, national origin, disability, status as a protected veteran, or any other protected characteristic.',
};
