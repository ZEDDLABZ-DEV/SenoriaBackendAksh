-- Source names where the lead arrived. Instagram becomes Insta.
-- A lead that arrived from Zoho is Zoho, regardless of the CRM Lead Source picklist.

ALTER TABLE "leads" DROP CONSTRAINT "leads_source_check";

UPDATE "leads" SET "source" = 'Insta' WHERE "source" = 'Instagram';

UPDATE "leads" SET "source" = 'Zoho' WHERE "external_source" = 'zoho';

ALTER TABLE "leads" ADD CONSTRAINT "leads_source_check" CHECK ("source" IN ('Facebook', 'Insta', 'Phone', 'Referral', 'Zoho'));
