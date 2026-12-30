/**
 * Starter knowledge base for the Aqtively CRM AI Coach.
 *
 * General US life insurance education, written for this CRM from public consumer
 * guidance. Compiled 2026-12-30 from:
 *   - NAIC consumer guide, Life Insurance: https://content.naic.org/consumer/life-insurance.htm
 *   - Social Security Administration, Survivor benefits: https://www.ssa.gov/survivor
 *   - 26 U.S.C. §101 (certain death benefits) and §7702 / §7702A (life insurance contracts, MEC):
 *     https://www.law.cornell.edu/uscode/text/26/101
 *   - FINRA investor education on life insurance: https://www.finra.org/investors
 *   - General state insurance law and NAIC model regulation practice.
 *
 * This is general education, NOT legal, tax, or underwriting advice. It has no
 * carrier rates or state-specific rules. For real quotes, product details, and
 * state rules, use the carrier's current documents and the state Department of
 * Insurance. Add those documents in the CRM Knowledge tab when available.
 *
 * `npm run kb:seed` loads these documents into the CRM tenant knowledge base and
 * replaces documents with the same title.
 */

export interface StarterDoc {
  title: string;
  source: string;
  text: string;
}

const SOURCE_NAIC = 'NAIC consumer guide (content.naic.org/consumer/life-insurance.htm) and FINRA investor education; general US education';

export const STARTER_DOCS: StarterDoc[] = [
  {
    title: 'Life Insurance Basics',
    source: SOURCE_NAIC,
    text: `Life insurance is a contract between a policy owner and an insurance company. The company pays a death benefit to the named beneficiary when the insured person dies, if the policy is in force and the claim qualifies.

Three people matter on most policies. The policy owner controls the policy and pays the premium. The insured is the person whose life is covered. The beneficiary receives the death benefit. A person can hold more than one role, but the roles are separate.

Two main classes of life insurance exist: term life and cash value life (permanent insurance such as whole life, universal life, indexed universal life, and variable universal life). Term covers a set number of years and builds no cash value. Cash value policies last longer and may build a savings or account value that the owner can use while alive, but they cost more and have more moving parts.

The premium depends on factors such as the insured's age, sex, health history, family history, nicotine use, coverage amount, policy type, and term length. A larger coverage amount or a longer term costs more. Health conditions can lead to a higher price, a modified offer (table rating), or a decline.

The policy is a legal contract. Read the actual policy and its riders. If a policy term expires, coverage ends unless it is renewed or converted. If a premium is not paid, the policy can lapse unless a grace period or cash value keeps it active. Grace periods, reinstatement rights, and other protections are set by the policy and state law.

Life insurance has a free look period after delivery. The buyer can usually cancel for a full refund within that period. Most states set it between 10 and 30 days; check the state rule and the policy.`,
  },
  {
    title: 'Final Expense Insurance',
    source: 'NAIC consumer life insurance guide; general US insurance practice. Carrier rules vary.',
    text: `Final expense insurance (also called burial insurance or funeral insurance) is a small whole life policy. It is designed to pay for funeral costs, burial or cremation, medical bills, and small debts left behind. It is not a way to replace full income.

Coverage amounts are usually small, often from about 5,000 to 25,000 dollars. The death benefit and premium stay level for life and build a small cash value. Because these policies use simplified issue underwriting, many have no medical exam. The application usually asks health questions, prescription history, and daily-living questions.

Graded benefit and waiting periods: many final expense policies pay a reduced benefit or return premiums if the insured dies from natural causes in the first two years. Accidental deaths are usually covered from day one. A two-year contestability period also applies. Ask for the exact waiting period and graded-benefit schedule in the policy.

Final expense usually costs more per thousand dollars of coverage than term life. It fits a client whose main goal is to avoid leaving funeral bills to family, often an older client on a fixed income. Compare the total cost with other options and make sure the premium fits the budget.

Never promise a rate, a guaranteed approval, or that no health question matters. Underwriting decisions come from the carrier. Check the state rules and the carrier's current product guide.

When the client says they want coverage to "not leave my kids a bill," confirm the funeral cost target and any existing coverage first, then size the policy to the need the client can afford.`,
  },
  {
    title: 'Term Life Insurance',
    source: SOURCE_NAIC,
    text: `Term life insurance covers the insured for a set period, such as 10, 15, 20, or 30 years. If the insured dies during the term, the beneficiary receives the death benefit. If the insured outlives the term, the policy usually ends and pays nothing. Term does not build cash value.

Term generally gives the most protection for the lowest premium in the early years. It fits temporary needs: replacing income while children are young, paying off a mortgage, covering a business loan, or covering the years until retirement savings are enough.

Most term policies are renewable. The owner can renew for another term without a new health exam, even if health has changed. The premium will usually be much higher at each renewal because the insured is older. Ask for the renewal schedule so the client is not surprised later.

Many term policies are convertible. The owner can turn all or part of the term policy into permanent coverage without a new medical exam, usually before a stated age or deadline. Ask about the conversion deadline and the products it can convert into.

Some term policies offer a return-of-premium rider that refunds premiums if the insured outlives the term. It costs more. Show both prices so the client can choose.

Explain "buy term and invest the difference" fairly. It can work when the client actually invests the difference and keeps the coverage. It can fail when the difference is spent and the renewal premium becomes unaffordable. Never claim one strategy is always better.

If the client wants coverage after the term ends, discuss conversion or a permanent policy early. Do not let a term policy simply expire when the client still needs coverage.`,
  },
  {
    title: 'Whole Life, Universal Life and Cash Value',
    source: SOURCE_NAIC,
    text: `Cash value life insurance lasts longer than a set term and may build a value the owner can use while alive. Main types are whole life, universal life, indexed universal life, and variable universal life.

Whole life is designed to stay in force for the insured's lifetime if premiums are paid as agreed. Premiums and the death benefit are usually fixed. It builds guaranteed cash value on a schedule in the policy. Many whole life policies are participating and may pay dividends. Dividends are not guaranteed; they are a share of the company's results and are decided each year.

Universal life is flexible. The owner may change the premium or death benefit within limits. Interest is credited to the policy value. Part of the return may not be guaranteed. If the policy value drops too low, the policy can lapse unless more premium is paid. The illustration shows assumptions, not a promise. Ask what part is guaranteed and what is not.

Indexed universal life credits interest linked to an index, with caps and participation rates. Returns are not the same as investing in the market. Variable universal life uses subaccounts and carries market risk; it is a security and needs the right license to sell.

Policy loans and withdrawals: the owner can borrow against cash value or take money out. Loans accrue interest. If the loan is not repaid, it is taken from the death benefit, and the policy can lapse if the loan grows too large. Surrender charges may apply if the owner cancels in the early years.

Tax rules: cash value grows tax-deferred. If a policy becomes a modified endowment contract (MEC) or lapses with a loan, different rules can apply. See the tax topic. Never call cash value a guaranteed investment or promise returns. Show the guaranteed column separately from the non-guaranteed columns.`,
  },
  {
    title: 'Life Insurance Riders and Options',
    source: SOURCE_NAIC,
    text: `A rider adds or changes a benefit in a policy. Riders cost extra premium, and each rider has its own rules, waiting periods, and limits. Always read the rider wording and show the cost.

Waiver of premium rider: the insurer waives premiums if the insured becomes disabled or ill as defined in the rider. Check the waiting period (often several months) and the definition of disability.

Accidental death benefit rider: pays an extra amount if death results from an accident. Some pay two or three times the base death benefit. Accidents are defined carefully and exclusions apply.

Guaranteed insurability rider: lets the owner buy more coverage at set ages or events without a new medical exam. The price of the added coverage depends on age, not health.

Accelerated death benefit rider: lets the insured take part of the death benefit early if diagnosed with a terminal illness (and sometimes chronic or critical illness). Taking it reduces the death benefit and may affect other benefits. It is not the same as long-term care insurance.

Child rider: covers children on a parent's policy, often as term coverage with a small benefit. Check whether it converts later.

Return of premium rider: refunds premiums if the insured outlives the term. It raises the premium.

Long-term care rider: pays for care needs from the policy's death benefit under stated conditions. Check limits and triggers.

Riders are optional and vary by carrier and state. Explain what the rider pays, when it pays, and what it costs before adding it. Do not describe a rider as "free" unless it truly has no cost, and do not promise a benefit the policy does not state.`,
  },
  {
    title: 'Underwriting, Application and Policy Delivery',
    source: 'General US insurance practice; NAIC consumer guidance; state law varies.',
    text: `Underwriting is how the insurance company decides whether to cover the applicant and at what price. The agent collects accurate answers on the application. Wrong or missing answers can cause a claim problem later.

Steps in a typical life application: complete the application and health questions, sign forms and authorizations, and pay the initial premium if required. The carrier may check prescription history, claims history, motor vehicle records, and databases such as MIB. Some policies need a paramedical exam with blood and urine. Many smaller or simpler policies use accelerated or simplified underwriting without an exam.

Possible decisions: approve at standard rates, approve with an extra charge (table rating), approve with exclusions, postpone, or decline. Only the carrier makes this decision. The agent must never promise approval or a rate before the carrier decides.

Contestability: in the first two years (in most states), the insurer can review or contest the policy for material misstatement on the application. After that period, most policies cannot be contested for misstatement except for fraud. Reinstated policies can start a new contestability period.

Suicide clause: most policies limit payment if the insured dies by suicide within two years of issue (some states have different limits). The policy usually returns premiums paid plus interest in that case.

Conditional receipt: if the initial premium is paid with the application, the receipt may provide temporary coverage while underwriting runs, under its terms. Explain the conditions, and never say coverage is active when the receipt does not say so.

Policy delivery: when the policy arrives, the owner should review it and sign the delivery receipt. The free look period starts at delivery (or as state law states), usually 10 to 30 days. If the client cancels during free look, the premium is refunded. Tell the client about the free look every time.`,
  },
  {
    title: 'Beneficiaries, Claims and Payout Options',
    source: SOURCE_NAIC,
    text: `The beneficiary is the person, people, trust, charity, or estate named to receive the death benefit. The policy owner can usually change the beneficiary while alive unless an irrevocable beneficiary is named.

Name a primary beneficiary and at least one contingent beneficiary. If the primary beneficiary dies first, the contingent receives the benefit. With several beneficiaries, the policy states the percentage each one receives.

Minor children: an insurance company generally will not pay a minor directly. A court-appointed guardian or a trust may be needed. Some families name a trust or a UTMA custodian. This is a legal question; tell the client to ask an attorney or tax advisor.

Per stirpes and per capita: these describe how a deceased beneficiary's share passes to their children or to the other named beneficiaries. Read the policy wording and explain the difference simply.

To change a beneficiary, the owner files the carrier's form. Do not promise a change is done until the carrier confirms it.

Claim steps for the beneficiary: contact the carrier, get a claim form, provide a certified death certificate and the policy or policy number, and complete any required proof-of-death form. The carrier pays after it reviews the claim.

Payout options usually include a lump sum, installments, or an interest-bearing account (retained asset account). The default is often a lump sum. Installment and account options may pay interest; check the rates and rules. Beneficiaries should know they can ask for a lump sum. Every state has an unclaimed-life-benefits or lost-policy search service; carriers can help find a lost policy.`,
  },
  {
    title: 'Life Insurance and Taxes',
    source: '26 U.S.C. §101 and §7702 / §7702A (law.cornell.edu); general IRS guidance. Not tax advice.',
    text: `This is general information, not tax advice. Tell clients to confirm with a licensed tax advisor.

Death benefit: under Internal Revenue Code section 101(a), life insurance proceeds paid because of the insured's death are generally free from federal income tax to the beneficiary. Exceptions exist, such as a policy transferred for valuable consideration (transfer-for-value rule) and interest paid on installment payouts. Interest paid on a retained payout is taxable as it is received.

Estate tax: if the insured owns the policy or has control over it (incidents of ownership) at death, the death benefit can be included in the insured's taxable estate under estate tax rules. An irrevocable life insurance trust (ILIT) or another owner can be used to keep it out of the estate. That is a legal and tax planning step; refer the client to an attorney.

Cash value: inside a life insurance policy, cash value generally grows tax-deferred. Surrendering the policy can trigger taxable income on the gain. Policy loans are generally not taxable while the policy stays in force, but if the policy lapses or is surrendered with a loan, cancellation-of-debt income can result. Dividends are a return of premium and are generally not taxed until they exceed the owner's basis.

MEC: a policy that fails the 7-pay test becomes a modified endowment contract (MEC). Distributions and loans from a MEC are taxed first-in-first-out (gains first), and a 10 percent penalty generally applies before age 59 and a half. Policies fails the test when they are funded too fast.

1035 exchanges: a life policy can be exchanged tax-free into another life policy or an annuity under section 1035, if the rules are followed.

Business uses: key-person and buy-sell policies have their own tax rules. Do not guess. Refer the client to a tax advisor.`,
  },
  {
    title: 'Social Security Survivor Benefits',
    source: 'Social Security Administration, Survivor benefits: ssa.gov/survivor (eligibility and amounts pages, checked 2026-12-30)',
    text: `Social Security pays monthly survivor benefits to some family members of a worker who died after paying Social Security taxes. It is not life insurance, and it may not be enough for a family, but it changes how much life insurance a client needs.

Who may qualify: a widow or widower age 60 or older (age 50 to 59 if disabled), who did not remarry before age 60 (age 50 if disabled). A widow or widower of any age who cares for the worker's child who is under 16 (or disabled). Unmarried children under 18 (up to 19 if still in high school). Adult children disabled before age 22. An ex-spouse married at least 10 years may qualify. Dependent parents age 62 or older supported by the worker may qualify.

Amounts: a surviving spouse can get about 71.5 percent of the worker's benefit starting at age 60, rising with age to 100 percent at full retirement age for survivors (age 66 to 67 depending on birth year). Children generally get about 75 percent of the parent's benefit. A family maximum limits the total paid to one family.

How to apply: apply by phone or online through SSA. Have the worker's Social Security number or date of birth and parents' names. Benefits are not automatic; survivors must apply.

Other income: if the survivor works, an earnings limit may reduce benefits temporarily. If a survivor qualifies for more than one benefit, they choose one; payments are not added together.

Practical point for agents: final expense and mortgage protection planning should account for any survivor benefits the family will already get. Do not tell a client they will get a specific dollar amount; send them to SSA for an estimate.`,
  },
  {
    title: 'Needs Analysis: How Much Coverage',
    source: 'General insurance planning practice (NAIC consumer guidance; FINRA investor education)',
    text: `Needs analysis compares the money a family would need after a death with the money already available. It is a conversation, not a sales trick. Ask questions, write the answers down, and show the math.

Common needs to count: final expenses (funeral, burial, medical bills, small debts). Mortgage and other debts. Income replacement for the years the family depends on the income. Childcare and education costs. Emergency fund and ongoing living costs. Business obligations if the client owns a business.

Existing resources to subtract: savings and investments, employer group life insurance, existing individual policies, Social Security survivor benefits, and any pension survivor benefits.

Simple methods agents use: the DIME method (Debt, Income, Mortgage, Education) gives a quick starting number. The income replacement method multiplies annual income by the years the family needs it. Both are starting points; check them against the real budget.

Affordability comes next. A policy that costs more than the client can sustain may lapse and waste money. Show a range of options: term for the biggest need, permanent coverage for lifelong needs such as final expenses or estate planning. Let the client choose within their budget.

Review on life changes: marriage, new child, new home, job change, income change, or a new health diagnosis. Needs change; coverage should be reviewed at least every few years or after big events.

Never guess a client's need from a rule of thumb alone. Do not call a need "covered" until the client confirms the numbers and the existing coverage.`,
  },
  {
    title: 'Objection Handling and Ethical Sales Talk',
    source: 'Agency sales practice guidance; NAIC consumer guidance and general state insurance law',
    text: `Objections are normal. A good agent listens, asks a question, gives a short honest answer, and checks in. Never pressure, shame, or scare the client into a sale.

"What is the price?" Do not give a number before you know age and health, and never promise a rate. Say: "The price depends on your age, health, and the amount you choose. Let me ask a few questions, and I will get you real numbers from the carrier." If the client says it is too expensive, ask what monthly amount fits the budget and show a smaller amount or term option.

"I do not need it right now." Ask what would happen to funeral costs or the mortgage today if something happened. Share the facts and let the client decide. Do not say "you must" or "you would be irresponsible."

"I have coverage at work." Ask how much it is, whether it stays if the job ends, and whether it is enough. Employer coverage is often small and ends with the job.

"I need to think about it." Ask what question is open, offer a clear next step (a short follow-up call or an appointment), and respect a no. Do not use false deadlines.

"I want to talk to my spouse." That is reasonable. Offer to include both of them. Never push a spouse to sign without talking to the other one.

Prohibited talk: do not say the death benefit is "guaranteed returns" or "an investment." Do not say "everyone is approved." Do not use fake testimonials or say you are from the government or Medicare. Do not twist an existing policy to make a new sale without a proper replacement review. Do not advise a client to drop other coverage without checking.

Close ethically: confirm the client knows what they bought, the premium, the waiting periods, and the free look right. Then ask for the next step.`,
  },
  {
    title: 'Agent Compliance and Consumer Protections',
    source: 'General US state insurance law and NAIC model regulation practice (Life Insurance Illustrations Model Regulation, Replacement of Life Insurance model act). Not legal advice.',
    text: `Life insurance rules are mainly state law, enforced by each state's Department of Insurance. Rules differ by state. Check the current state rule and the carrier's compliance guidance before you say or do something new.

Licensing and appointment: an agent must hold a resident (and non-resident if needed) license for the state where the sale happens, the right line of authority (life), and an appointment from the carrier. Only sell products you are licensed and appointed for. Variable products need a securities license too.

Suitability and needs: gather the client's needs, financial goals, and ability to pay before recommending a policy. Recommend what fits the client, not only what pays the highest commission. Document the conversation.

Illustrations: life insurance illustrations must follow the state's illustration regulation. Show guaranteed and non-guaranteed columns. Do not present non-guaranteed values as expected or certain results. Never call cash value an investment without explaining the risks.

Replacement: if a new policy replaces or uses values from an existing policy, the application must disclose it and follow the state replacement rules, including notices and possibly a 30-day free look for replacement policies. Never churn or twist a client's policy just to earn a new commission.

Prohibited acts in most states: misrepresentation of policy terms, false statements about the company or a competitor, rebating (giving part of the premium or gifts from the premium back to the buyer), illegal inducements, and unfair trade practices.

Advertising, texts, and calls: obey the TCPA and state telemarketing rules for calls and texts. Keep the client's written consent. Obey state recording and monitoring consent law; some states need all parties to agree before recording a call. Tell the client if an AI assistant or note-taker listens, as a best practice.

Disclosing role: say you are a licensed insurance agent and which carrier you represent. Do not say you are from the government or Medicare.

Privacy: protect client data. Do not share personal information without a business reason and consent.

Not legal, tax, or medical advice: do not give it. Refer the client to a licensed professional.`,
  },
  {
    title: 'Life Insurance Glossary',
    source: 'NAIC consumer life insurance guide; general US insurance practice',
    text: `Agent: a licensed person who sells insurance for a carrier. Appointment: the carrier's written permission for an agent to sell its products.

Beneficiary: the person or entity named to receive the death benefit. Cash value: the savings value inside a permanent policy, on the policy's value schedule. Contingent beneficiary: the backup beneficiary if the primary one cannot receive the benefit.

Contestability period: usually the first two years of a policy, when the insurer can contest a claim for material misstatement. Conversion: turning a term policy into permanent coverage without a new exam, within limits.

Death benefit: the amount the policy pays on a qualifying death. Dividend: a share of a participating insurer's results paid to some policyholders; not guaranteed.

Free look: the right to cancel a new policy for a full refund within the period stated by state law and the policy (often 10 to 30 days).

Grace period: extra time after a missed premium due date before the policy lapses. Graded benefit: a final expense benefit that pays less, or returns premium, if death is from natural causes in the first two years.

Illustration: a projection of policy values under guaranteed and non-guaranteed assumptions. Not a promise.

MEC: modified endowment contract, a policy that fails the federal 7-pay test and gets stricter tax rules. Underwriting: the carrier's review of health and other risk factors. Simplified issue: underwriting without a medical exam, using health questions. Table rating: an extra charge for health risk.

Premium: the payment for insurance. Rider: an extra benefit added to a policy, usually for an extra cost. Surrender charge: a fee for canceling certain permanent policies early.

Waiver of premium: a rider that waives premiums during a qualifying disability. Per stirpes: a beneficiary share that passes to a deceased beneficiary's descendants.`,
  },
];
