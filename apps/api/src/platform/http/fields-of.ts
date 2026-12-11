/**
 * The properties of a response class as a plain object type. A response class's constructor takes one, so the
 * class is built from named fields rather than from an object literal posing as an instance. Not for request
 * classes: the validation pipe calls their constructors with no arguments.
 */
export type FieldsOf<T> = { readonly [K in keyof T]: T[K] };
