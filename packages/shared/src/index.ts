export type TenantIdentity = {
  companyId: string;
  userId: string;
  scopes: string[];
};

export const MAIL_READ_SCOPE = "mail:read";
export const MAIL_WRITE_SCOPE = "mail:write";
