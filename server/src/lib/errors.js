export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
export const badRequest = (msg, details) => new ApiError(400, 'BAD_REQUEST', msg, details);
export const unauthorized = (msg = 'Please sign in') => new ApiError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'You are not allowed to do this') => new ApiError(403, 'FORBIDDEN', msg);
export const notFound = (what = 'Resource') => new ApiError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code, msg) => new ApiError(409, code, msg);

/** First row, or 404. */
export const one = (result, what) => {
  if (!result.rows[0]) throw notFound(what);
  return result.rows[0];
};

const CONSTRAINTS = {
  product_variants_qty_on_hand_check: [409, 'OUT_OF_STOCK', 'Not enough stock'],
  uq_users_email_lower: [409, 'EMAIL_TAKEN', 'An account with this email already exists'],
  users_ph_no_key: [409, 'PHONE_TAKEN', 'This phone number is already in use'],
  reviews_user_id_product_id_key: [409, 'ALREADY_REVIEWED', 'You already reviewed this product'],
  uq_products_slug: [409, 'SLUG_TAKEN', 'This slug is already in use'],
  product_variants_sku_key: [409, 'SKU_TAKEN', 'This SKU is already in use'],
  orders_billing_gstin: [400, 'INVALID_GSTIN', 'This GSTIN is not valid'],
};

/** Turns database errors into API errors. Returns null for real bugs and outages. */
export function fromDatabase(err) {
  if (typeof err?.code !== 'string' || err.severity === undefined) return null;
  if (err.constraint && CONSTRAINTS[err.constraint]) return new ApiError(...CONSTRAINTS[err.constraint]);
  switch (err.code) {
    case 'P0001': // RAISE EXCEPTION in the schema: a business rule, written to be read by people
      if (err.message.startsWith('prices have changed')) return new ApiError(409, 'PRICE_CHANGED', err.message);
      return new ApiError(422, 'BUSINESS_RULE', err.message);
    case '42501': return forbidden();
    case '23505': return conflict('DUPLICATE', 'This already exists');
    case '23P01': return conflict('OVERLAP', 'This overlaps with an existing entry');
    case '23503': return conflict('REFERENCE', 'This refers to something that does not exist, or is still in use');
    case '23502': return badRequest(`"${err.column}" is required`);
    case '23514': return badRequest('A value is not allowed', { constraint: err.constraint });
    case '40001': case '40P01': return new ApiError(503, 'RETRY', 'Busy, please try again');
    default:
      return err.code.startsWith('22') ? badRequest('A value has the wrong format or size') : null;
  }
}
