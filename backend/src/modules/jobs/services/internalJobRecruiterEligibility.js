const User = require('../../auth/models/user');
const Organization = require('../../admin/models/organization');
const Membership = require('../../admin/models/membership');
const Team = require('../../admin/models/team');

// Read-only counterpart to the recruiter job authority check. Keep filtering
// inside MongoDB so denied jobs never consume any of the fifty discovery slots.
const recruiterEligibilityStages = [
  {
    $lookup: {
      from: User.collection.name,
      localField: 'recruiterId',
      foreignField: '_id',
      pipeline: [
        { $match: { role: 'recruiter', isActive: { $ne: false } } },
        {
          $project: {
            organizationId: 1,
            affiliationId: {
              $convert: {
                input: {
                  $cond: [
                    { $eq: [{ $type: '$organizationId' }, 'string'] },
                    { $trim: { input: '$organizationId' } },
                    '$organizationId'
                  ]
                },
                to: 'objectId',
                onError: null,
                onNull: null
              }
            }
          }
        },
        {
          $lookup: {
            from: Organization.collection.name,
            localField: 'affiliationId',
            foreignField: '_id',
            pipeline: [{ $project: { _id: 1 } }],
            as: 'affiliation'
          }
        }
      ],
      as: 'recruiter'
    }
  },
  { $unwind: '$recruiter' },
  {
    $lookup: {
      from: Membership.collection.name,
      localField: 'recruiterId',
      foreignField: 'userId',
      let: { missingAffiliation: { $eq: [{ $size: '$recruiter.affiliation' }, 0] } },
      pipeline: [
        { $match: { status: 'active', $expr: '$$missingAffiliation' } },
        { $sort: { updatedAt: -1, _id: -1 } },
        { $limit: 1 },
        { $project: { organizationId: 1 } }
      ],
      as: 'fallback'
    }
  },
  {
    $match: {
      $expr: {
        $eq: [
          '$organizationId',
          {
            $cond: [
              { $gt: [{ $size: '$recruiter.affiliation' }, 0] },
              '$recruiter.organizationId',
              { $first: '$fallback.organizationId' }
            ]
          }
        ]
      }
    }
  },
  {
    $lookup: {
      from: Membership.collection.name,
      localField: 'recruiterId',
      foreignField: 'userId',
      let: { organization: '$organizationId' },
      pipeline: [
        { $match: { $expr: { $eq: ['$organizationId', '$$organization'] } } },
        { $project: { status: 1, teamId: 1 } }
      ],
      as: 'memberships'
    }
  },
  {
    $match: {
      memberships: { $not: { $elemMatch: { teamId: null, status: { $ne: 'active' } } } }
    }
  },
  {
    $lookup: {
      from: Team.collection.name,
      localField: 'memberships.teamId',
      foreignField: '_id',
      let: {
        organization: '$organizationId',
        activeTeamIds: {
          $map: {
            input: {
              $filter: { input: '$memberships', cond: { $eq: ['$$this.status', 'active'] } }
            },
            in: { $ifNull: ['$$this.teamId', null] }
          }
        }
      },
      pipeline: [
        {
          $match: {
            isActive: true,
            $expr: {
              $and: [
                { $eq: ['$organizationId', '$$organization'] },
                { $in: ['$_id', '$$activeTeamIds'] }
              ]
            }
          }
        },
        { $limit: 1 },
        { $project: { _id: 1 } }
      ],
      as: 'grants'
    }
  },
  {
    $match: {
      $or: [
        { 'recruiter.affiliation.0': { $exists: true }, memberships: { $size: 0 } },
        { memberships: { $elemMatch: { teamId: null, status: 'active' } } },
        { 'grants.0': { $exists: true } }
      ]
    }
  }
];

module.exports = recruiterEligibilityStages;
