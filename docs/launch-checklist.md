# First sale checklist

- [ ] **Move customer sign-in to WorkOS AuthKit.** Verify that a new user gets an empty planner and a returning user can open their existing tasks and chats.
- [ ] **Set up subscription billing.** Stripe is the current candidate. Verify in test mode that checkout unlocks the paid plan for the correct account and cancellation ends access at the expected time.
- [ ] **Add an in-app feedback form.** A user can submit feedback, see confirmation, and have their message reach an inbox we monitor.
- [ ] **Decide launch pricing.** Choose the price, what the free and paid plans include, and what happens when someone uses their AI allowance. The current proposal is $8 USD/month for Pro. Use the [hosting cost model](./twodo-hosting-model.xlsx) to check the decision before publishing it.

## Positioning and landing page

- [ ] **Test what speaks to the first buyers.** Ask independent consultants and freelancers to walk through a recent client follow-up. Try landing-page copy in their own words and check whether they can name a situation where they would use Twodo.
- [ ] **Revamp the landing page with pricing and a product walkthrough.** Show the launch plans and what each includes. Walk visitors through capturing a promise in a meeting note, finding it in the weekly plan, and reviewing a suggested change when the client moves the deadline. Link the walkthrough to a starter template visitors can try.

## First-run experience

- [ ] **Ship prebuilt notebook templates.** Start with a client meeting note and a weekly client review. Include a filled-in example and an editable copy users can start with in their own planner.
- [ ] **Add onboarding.** Let a new user choose a starter template or a blank notebook, write their first note, and see a task from it appear in Week. Make the flow skippable.
- [ ] **Make Vim mode an explicit choice.** Surface the existing **Settings → Keybinds → Vim shortcuts** toggle during onboarding. Verify that someone can type normally with it off, enable Vim later, and retain their choice after a reload.
- [ ] **Add default skill setups and use-case walkthroughs for professionals.** Start with a consultant preparing for a client call and a freelancer reviewing deliverables. For each, provide a ready-to-use skill setup and a worked example showing the starting notes, what the agent proposes, and what the user approves.
