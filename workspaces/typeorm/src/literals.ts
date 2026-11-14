// The literals of the package get their FQNs here (the literal files hold only their lists):
// their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { TypeormDialectItems } from './typeorm-dialect.ts';
import { TypeormRelationKindItems } from './typeorm-relation-kind.ts';

defineLiteral(TypeormRelationKindItems, 'leyyo.orm.TypeormRelationKind');
defineLiteral(TypeormDialectItems, 'leyyo.orm.TypeormDialect');
