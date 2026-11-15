// The literals of the package get their FQNs here (the literal files hold only their lists):
// their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { OrmErrorKindItems } from './orm-error-kind.ts';
import { OrmFieldKindItems } from './orm-field-kind.ts';
import { OrmIdTypeItems } from './orm-id-type.ts';
import { OrmOnDeleteItems } from './orm-on-delete.ts';
import { OrmRelationKindItems } from './orm-relation-kind.ts';
import { OrmResultItems } from './orm-result.ts';

defineLiteral(OrmResultItems, 'leyyo.orm.OrmResult');
defineLiteral(OrmIdTypeItems, 'leyyo.orm.OrmIdType');
defineLiteral(OrmFieldKindItems, 'leyyo.orm.OrmFieldKind');
defineLiteral(OrmOnDeleteItems, 'leyyo.orm.OrmOnDelete');
defineLiteral(OrmRelationKindItems, 'leyyo.orm.OrmRelationKind');
defineLiteral(OrmErrorKindItems, 'leyyo.orm.OrmErrorKind');
