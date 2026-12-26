// The tax depends on the state, and a misspelt one silently counts as "another state".
// So Indian addresses must use one of these names, and tax_rates.region_code must too.
export const REGIONS = {
  IN: ['Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh',
    'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana',
    'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep',
    'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry',
    'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand',
    'West Bengal'],
};
/** The official spelling, the input itself for countries without a list, or null when unknown. */
export function canonicalRegion(countryCode, state) {
  const list = REGIONS[countryCode];
  if (!list) return state ?? null;
  return list.find((r) => r.toLowerCase() === state?.trim().toLowerCase()) ?? null;
}
