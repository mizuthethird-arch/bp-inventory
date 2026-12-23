const FORMAT = /^([0-9]{8}|[0-9]{12,13})$/;

/** True for an EAN-8, UPC-A or EAN-13 whose last digit is the right check digit. */
export function isBarcode(code: string): boolean {
  if (!FORMAT.test(code)) return false;
  const sum = [...code].reverse().reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0;
}
