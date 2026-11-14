// The literals of the package get their FQNs here (the literal files hold only their lists):
// their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { OrmFieldKindItems } from './orm-field-kind.ts';
import { OrmIdTypeItems } from './orm-id-type.ts';
import { OrmResultItems } from './orm-result.ts';

defineLiteral(OrmResultItems, 'leyyo.orm.OrmResult');
defineLiteral(OrmIdTypeItems, 'leyyo.orm.OrmIdType');
defineLiteral(OrmFieldKindItems, 'leyyo.orm.OrmFieldKind');
