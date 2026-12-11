/** A mobile number that no other test uses, starting with 0 like a Ghana number. */
export const uniquePhone = (): string => "0" + String(Math.floor(100_000_000 + Math.random() * 899_999_999));
