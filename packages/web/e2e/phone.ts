const digit = (min: number, max: number): number => min + Math.floor(Math.random() * (max - min + 1));

/** A US mobile number no other test uses, typed the way a shopper would: (AAA) EEE-LLLL. Area code and exchange start with 2-9. */
export const uniquePhone = (): string => {
  const area = `${digit(2, 9)}${digit(0, 9)}${digit(0, 9)}`;
  const exchange = `${digit(2, 9)}${digit(0, 9)}${digit(0, 9)}`;
  const line = String(digit(1000, 9999));
  return `(${area}) ${exchange}-${line}`;
};

/** The stored form of a number typed as (AAA) EEE-LLLL: +1AAAEEELLLL. */
export const phoneKey = (typed: string): string => `+1${typed.replace(/\D/g, "")}`;
