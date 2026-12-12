import { applyDecorators } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsIn } from 'class-validator';
import { IsDisplayName } from '../http/display-name';
import { PERMISSIONS } from './permissions';

/** The longest role name, in characters. The database checks the same bound. */
export const MAX_ROLE_NAME_LENGTH = 100;
/** Bounds the work one request can ask for. Repeated keys count once, so this is far above any real list. */
export const MAX_PERMISSIONS_IN_REQUEST = 100;

/** Request validation: the property is a role name (a display name of 1 to 100 characters). */
export function IsRoleName(): PropertyDecorator {
  return IsDisplayName(MAX_ROLE_NAME_LENGTH);
}

/** Request validation: the property is a list of permission keys the API defines. */
export function IsPermissionKeyList(): PropertyDecorator {
  return applyDecorators(
    IsArray(),
    ArrayMaxSize(MAX_PERMISSIONS_IN_REQUEST),
    IsIn(PERMISSIONS, {
      each: true,
      message: 'each value in $property must be a permission key the API defines',
    }),
  );
}
