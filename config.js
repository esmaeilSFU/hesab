// Hesab accounts (Supabase). Both values are public by design: they identify the project, and every
// table is protected by row-level security (see supabase/schema.sql). Never put the service_role key here.
// Leave them empty and the app works as before, with no account features.
export const SUPABASE = {
  url: 'https://uhuedboizkaxsedprblf.supabase.co',      
  anonKey: 'sb_publishable_D6CCp2ed4Xpm5L6fnxn9eA_QMRFhSCr',  // Project Settings → API → anon / publishable key
};
